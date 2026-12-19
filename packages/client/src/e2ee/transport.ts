import { MAX_WEBSOCKET_MESSAGE_BYTES } from "@hoorse/protocol/websocket-message-limit";
import type { DaemonTransport, DaemonTransportFactory } from "../daemon-client-transport-types.js";
import {
  createTransportListeners,
  DaemonMessageTooLargeError,
} from "../daemon-client-transport-utils.js";
import { maxSealedPlaintextBytes, startE2eeHandshake, type E2eeChannel } from "./channel.js";
import { DH_BYTES, NoiseEntropyError } from "./noise/index.js";
import type { E2eePrimitives } from "./primitives.js";
import { encodeUtf8 } from "./utf8.js";

export const E2EE_WS_PATH = "/ws/e2ee";
/** The client's close for a failed handshake or record. Browser-safe (3000-4999). */
export const E2EE_CLOSE_CODE = 4003;
export const E2EE_HANDSHAKE_FAILED = "e2ee_handshake_failed";
export const E2EE_RECORD_REJECTED = "e2ee_record_rejected";
/** This device could not draw the ephemeral secret: no usable `crypto.getRandomValues`. */
export const E2EE_RANDOMNESS_UNAVAILABLE = "e2ee_randomness_unavailable";
/**
 * What the client reports for a close frame that claims an e2ee failure it did not detect. Close
 * frames are not authenticated, so anyone on the path could have sent it.
 */
const NEUTRAL_CLOSE = { code: 1006, reason: "" } as const;
/** The daemon's closes; it runs on Bun, which may send any code. */
export const E2EE_DAEMON_HANDSHAKE_CLOSE_CODE = 1008;
export const E2EE_DAEMON_RECORD_CLOSE_CODE = 1011;

/** The daemon accepts a WebSocket message up to this size; a sealed frame must fit in one. */
const MAX_PLAINTEXT_BYTES = maxSealedPlaintextBytes(MAX_WEBSOCKET_MESSAGE_BYTES);

/**
 * Wraps a transport factory in the encrypted route channel. `onOpen` fires once the daemon proved
 * it holds the pinned key, and `onMessage` yields the decrypted frames with their kind. A failed
 * handshake or record closes the socket with {@link E2EE_CLOSE_CODE} and reports `onClose` with
 * that code and {@link E2EE_HANDSHAKE_FAILED} or {@link E2EE_RECORD_REJECTED} at once.
 *
 * The daemon's own handshake refusal, a 1008 `e2ee_handshake_failed` close before message 2, is
 * reported as {@link E2EE_HANDSHAKE_FAILED} too. It is unauthenticated, so treat it as a hint:
 * re-read the key over a route that can vouch for it before telling the user it changed. Any other close that
 * carries 4003 or an `e2ee_` reason is reported as an abnormal close (1006).
 *
 * `options.primitives` runs the handshake's X25519 and every record's ChaCha20-Poly1305. A
 * primitive that throws, or returns the wrong type or length, fails the handshake or the record
 * like a bad message.
 */
export function createEncryptedTransportFactory(
  inner: DaemonTransportFactory,
  daemonPublicKey: Uint8Array,
  options: { primitives: E2eePrimitives },
): DaemonTransportFactory {
  if (daemonPublicKey.byteLength !== DH_BYTES) {
    throw new Error("Daemon public key must be 32 bytes");
  }
  const key = daemonPublicKey.slice();
  const { primitives } = options;
  return (transportOptions) => createEncryptedTransport(inner(transportOptions), key, primitives);
}

function createEncryptedTransport(
  transport: DaemonTransport,
  key: Uint8Array,
  primitives: E2eePrimitives,
): DaemonTransport {
  const { opens, closes, errors, messages, subscribe } = createTransportListeners();
  let state: "connecting" | "handshaking" | "open" | "closed" = "connecting";
  let handshake: ReturnType<typeof startE2eeHandshake> | null = null;
  let channel: E2eeChannel | null = null;
  let closeReported = false;

  const end = () => {
    state = "closed";
    handshake = null;
    channel?.close();
    channel = null;
  };
  const reportClose = (event: unknown) => {
    if (closeReported) return;
    closeReported = true;
    for (const handler of closes) handler(event);
  };
  const fail = (
    reason:
      | typeof E2EE_HANDSHAKE_FAILED
      | typeof E2EE_RECORD_REJECTED
      | typeof E2EE_RANDOMNESS_UNAVAILABLE,
  ) => {
    if (state === "closed") return;
    end();
    try {
      transport.close(E2EE_CLOSE_CODE, reason);
    } catch {
      // Already closing; the report below stands for it.
    }
    reportClose({ code: E2EE_CLOSE_CODE, reason });
  };

  transport.onOpen(() => {
    // An Android socket closed while connecting can still open later; it is being closed.
    if (state !== "connecting") return;
    try {
      handshake = startE2eeHandshake(key, primitives);
    } catch (error) {
      // Only the entropy draw is this device's randomness. Anything else here, such as the public
      // key, es or the payload's seal failing in the primitives, is a handshake failure with the
      // fixed reason; the error's own text goes nowhere.
      fail(
        error instanceof NoiseEntropyError ? E2EE_RANDOMNESS_UNAVAILABLE : E2EE_HANDSHAKE_FAILED,
      );
      return;
    }
    state = "handshaking";
    try {
      const sent = transport.send(toArrayBuffer(handshake.message1));
      // A socket that fails a 48-byte write is closing; its close event reports it.
      if (sent) void sent.catch(() => undefined);
    } catch {
      // Same: the close event follows.
    }
  });

  transport.onMessage((data, isBinary) => {
    if (state === "handshaking" && handshake) {
      if (!isBinary || !(data instanceof ArrayBuffer)) {
        fail(E2EE_HANDSHAKE_FAILED);
        return undefined;
      }
      try {
        channel = handshake.finish(new Uint8Array(data));
      } catch {
        fail(E2EE_HANDSHAKE_FAILED);
        return undefined;
      }
      handshake = null;
      state = "open";
      for (const handler of opens) handler();
      return undefined;
    }
    if (state !== "open" || !channel) return undefined;
    if (!isBinary || !(data instanceof ArrayBuffer)) {
      fail(E2EE_RECORD_REJECTED);
      return undefined;
    }
    let frame: string | ArrayBuffer;
    try {
      frame = channel.open(new Uint8Array(data));
    } catch {
      fail(E2EE_RECORD_REJECTED);
      return undefined;
    }
    const binary = typeof frame !== "string";
    const settled: Promise<void>[] = [];
    for (const handler of messages) {
      const result = handler(frame, binary);
      if (result) settled.push(result);
    }
    return settled.length > 0 ? Promise.all(settled).then(() => undefined) : undefined;
  });

  transport.onClose((event) => {
    const handshaking = state === "handshaking";
    end();
    const reason = closeReason(event);
    // The daemon refused message 1: it holds another key, or a stale client sent garbage.
    if (handshaking && reason === E2EE_HANDSHAKE_FAILED) {
      reportClose({ code: E2EE_CLOSE_CODE, reason: E2EE_HANDSHAKE_FAILED });
      return;
    }
    // Only failures this wrapper detected carry 4003 or an e2ee_ reason.
    const forged = closeCode(event) === E2EE_CLOSE_CODE || reason?.startsWith("e2ee_") === true;
    reportClose(forged ? { ...NEUTRAL_CLOSE } : event);
  });

  transport.onError((event) => {
    if (closeReported) return;
    for (const handler of errors) handler(event);
  });

  return {
    send(data) {
      if (state !== "open" || !channel) throw new Error("Encrypted transport is not open");
      const text = typeof data === "string";
      const bytes = text ? encodeUtf8(data) : asBytes(data);
      // Refuse before the nonce is spent: the connection stays usable, as on a plain route.
      if (bytes.byteLength > MAX_PLAINTEXT_BYTES) {
        throw new DaemonMessageTooLargeError(bytes.byteLength, MAX_PLAINTEXT_BYTES);
      }
      let record: Uint8Array;
      try {
        record = channel.sealBytes(text ? "text" : "binary", bytes);
      } catch (error) {
        fail(E2EE_RECORD_REJECTED);
        throw error;
      }
      return transport.send(toArrayBuffer(record));
    },
    close(code, reason) {
      if (state !== "closed") end();
      transport.close(code, reason);
    },
    ...subscribe,
  };
}

function asBytes(data: Uint8Array | ArrayBuffer): Uint8Array {
  return data instanceof Uint8Array ? data : new Uint8Array(data);
}

function closeCode(event: unknown): number | null {
  if (!event || typeof event !== "object" || !("code" in event)) return null;
  return typeof event.code === "number" ? event.code : null;
}

function closeReason(event: unknown): string | null {
  if (!event || typeof event !== "object" || !("reason" in event)) return null;
  return typeof event.reason === "string" ? event.reason : null;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const { buffer } = bytes;
  if (
    buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === buffer.byteLength
  ) {
    return buffer;
  }
  return bytes.slice().buffer;
}
