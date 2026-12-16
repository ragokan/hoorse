import type { Logger } from "../logger.js";
import {
  acceptE2eeHandshake,
  E2EE_DAEMON_HANDSHAKE_CLOSE_CODE,
  E2EE_DAEMON_RECORD_CLOSE_CODE,
  E2EE_HANDSHAKE_FAILED,
  E2EE_RECORD_REJECTED,
  type E2eeChannel,
  type E2eeKeyPair,
} from "@hoorse/client/e2ee";
import { nobleE2eePrimitives } from "@hoorse/client/e2ee/noble";

const WS_CLOSE_HANDSHAKE_TIMEOUT = 4001;
const WS_CLOSE_MESSAGE_TOO_BIG = 1009;

/** The physical socket calls the encrypted route needs; `BunPhysicalSocket` provides them. */
export interface EncryptablePhysicalSocket {
  onMessage: (data: string | Buffer) => void;
  onClose: (code: number, reason: string) => void;
  onError: (error: unknown) => void;
  readonly closed: Promise<void>;
  readonly readyState: number;
  send(data: string | Uint8Array | ArrayBuffer): number;
  close(code?: number, reason?: string): void;
  terminate(): void;
  waitForDrain(): Promise<void>;
}

/**
 * A physical socket behind the encrypted route channel. It has the physical socket's shape, so the
 * WebSocket server's hello, delivery, backpressure and close handling run on it unchanged: `send`
 * seals one record per frame and `message` carries decrypted text as a string and binary as a
 * Buffer, as Bun delivers them on `/ws`.
 */
export class EncryptedSocket {
  /** The one consumer's handlers, as on the physical socket. */
  onMessage: (data: string | Buffer) => void = () => undefined;
  onClose: (code: number, reason: string) => void = () => undefined;
  onError: (error: unknown) => void = () => undefined;

  constructor(
    private readonly physical: EncryptablePhysicalSocket,
    private readonly channel: E2eeChannel,
    private readonly options: {
      logger: Logger;
      /** Largest record this socket opens now; a bigger one closes with 1009 before decryption. */
      maxRecordBytes: (socket: EncryptedSocket) => number;
    },
  ) {
    physical.onMessage = (data) => this.receive(data);
    physical.onClose = (code, reason) => {
      channel.close();
      this.onClose(code, reason);
    };
    physical.onError = (error) => this.onError(error);
  }

  get closed(): Promise<void> {
    return this.physical.closed;
  }

  get readyState(): number {
    return this.physical.readyState;
  }

  /** Returns Bun's send result: -1 queued behind backpressure, 0 dropped, otherwise bytes sent. */
  send(data: string | Uint8Array | ArrayBuffer): number {
    if (this.physical.readyState !== 1) return 0;
    const record = this.channel.seal(data);
    const result = this.physical.send(record);
    // A dropped record leaves a gap in the nonce sequence the client can never read past.
    if (result === 0) this.physical.terminate();
    return result;
  }

  waitForDrain(): Promise<void> {
    return this.physical.waitForDrain();
  }

  close(code?: number, reason?: string): void {
    this.physical.close(code, reason);
  }

  terminate(): void {
    this.physical.terminate();
  }

  private receive(data: unknown): void {
    if (this.physical.readyState !== 1) return;
    const record = binaryBytes(data);
    if (!record) {
      this.reject("Closed an encrypted connection after a plaintext frame");
      return;
    }
    const limit = this.options.maxRecordBytes(this);
    if (record.byteLength > limit) {
      this.options.logger.warn(
        { bytes: record.byteLength, limit },
        "Closed an encrypted connection after an oversized record",
      );
      this.physical.close(WS_CLOSE_MESSAGE_TOO_BIG, "Message too big");
      return;
    }
    let frame: string | ArrayBuffer;
    try {
      frame = this.channel.open(record);
    } catch {
      this.reject("Closed an encrypted connection after a rejected record");
      return;
    }
    this.onMessage(typeof frame === "string" ? frame : Buffer.from(frame));
  }

  private reject(message: string): void {
    this.channel.close();
    this.options.logger.warn(message);
    this.physical.close(E2EE_DAEMON_RECORD_CLOSE_CODE, E2EE_RECORD_REJECTED);
  }
}

/**
 * Runs the daemon side of the handshake on a fresh `/ws/e2ee` socket and hands the encrypted
 * socket to `onOpen`. The first frame must be message 1 for this daemon's key; anything else
 * closes with 1008 and `e2ee_handshake_failed`, which the client reports as a key failure.
 */
export function acceptEncryptedSocket(
  physical: EncryptablePhysicalSocket,
  options: {
    keyPair: E2eeKeyPair;
    timeoutMs: number;
    logger: Logger;
    maxRecordBytes: (socket: EncryptedSocket) => number;
    onOpen: (socket: EncryptedSocket) => void;
  },
): void {
  const { logger } = options;
  let settled = false;
  const settle = () => {
    settled = true;
    clearTimeout(timeout);
  };
  const timeout = setTimeout(() => {
    if (settled) return;
    settle();
    // Like a missing hello: an attempt the client abandoned or a path that died mid-connect.
    logger.info(
      { timeoutMs: options.timeoutMs },
      "Closing encrypted connection without a handshake",
    );
    physical.close(WS_CLOSE_HANDSHAKE_TIMEOUT, "Handshake timeout");
  }, options.timeoutMs);
  (timeout as unknown as { unref?: () => void }).unref?.();

  physical.onClose = settle;
  physical.onMessage = (data) => {
    if (settled) return;
    settle();
    const message1 = binaryBytes(data);
    let accepted: ReturnType<typeof acceptE2eeHandshake>;
    try {
      if (!message1) throw new Error("plaintext frame");
      accepted = acceptE2eeHandshake(options.keyPair, message1, nobleE2eePrimitives);
    } catch {
      // A client pinned to another key, or not speaking this channel at all.
      logger.warn("Rejected an encrypted connection whose handshake was not for this daemon's key");
      physical.close(E2EE_DAEMON_HANDSHAKE_CLOSE_CODE, E2EE_HANDSHAKE_FAILED);
      return;
    }
    const socket = new EncryptedSocket(physical, accepted.channel, {
      logger,
      maxRecordBytes: options.maxRecordBytes,
    });
    // The socket's handlers are bound before message 2 lets the client send its first record.
    options.onOpen(socket);
    if (physical.readyState === 1 && physical.send(accepted.message2) === 0) physical.terminate();
  };
}

function binaryBytes(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data))
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return null;
}
