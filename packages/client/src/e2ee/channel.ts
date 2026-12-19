/**
 * The encrypted route channel: `Noise_NK_25519_ChaChaPoly_SHA256` bound to the daemon's static
 * key, then protected records. Adapted from Apache-2.0 licensed code; see LICENSE.
 * Protected mode only, with no JSON envelopes, legacy mode, capability
 * flags or hello retries. docs/security.md#encrypted-routes owns the rules.
 *
 * Each step is one binary WebSocket frame:
 *
 *   client → daemon  message 1, `-> e, es`   e (32) || tag (16), empty payload
 *   daemon → client  message 2, `<- e, ee`   e (32) || tag (16), empty payload
 *   either way      one protected record per application frame (protected-records.ts)
 */
import {
  createNoiseInitiator,
  createNoiseResponder,
  NoiseProtocolError,
  type CipherState,
  type NoiseKeyPair,
} from "./noise/index.js";
import type { E2eePrimitives } from "./primitives.js";
import {
  decodeProtectedRecord,
  encodeProtectedRecord,
  protectedRecordByteLength,
  type FrameKind,
} from "./protected-records.js";
import { decodeUtf8, encodeUtf8 } from "./utf8.js";

const E2EE_PROLOGUE = encodeUtf8("hoorse-e2ee/1");
/** Both handshake messages: an ephemeral key and the tag over an empty payload. */
export const E2EE_HANDSHAKE_MESSAGE_BYTES = 48;
const EMPTY = new Uint8Array(0);

export type E2eeFrame = string | Uint8Array | ArrayBuffer;

/**
 * Transport keys for one connection. Records are sealed and opened in wire order; any failure
 * throws a NoiseProtocolError and the caller must close the socket, because a counter that skipped
 * a record never lines up again.
 */
export class E2eeChannel {
  private closed = false;

  constructor(
    private readonly sender: CipherState,
    private readonly receiver: CipherState,
  ) {}

  /** Encrypts one frame. Reserves the next nonce synchronously, so seal in send order. */
  seal(frame: E2eeFrame): Uint8Array {
    if (typeof frame === "string") return this.sealBytes("text", encodeUtf8(frame));
    return this.sealBytes("binary", frame instanceof Uint8Array ? frame : new Uint8Array(frame));
  }

  /** Encrypts a frame whose text is already UTF-8, so a caller can check its size first. */
  sealBytes(kind: FrameKind, bytes: Uint8Array): Uint8Array {
    if (this.closed) throw new NoiseProtocolError("channel closed");
    return encodeProtectedRecord(kind, bytes, this.sender);
  }

  /** Decrypts one record into a string for a text frame or an ArrayBuffer for a binary one. */
  open(record: Uint8Array): string | ArrayBuffer {
    if (this.closed) throw new NoiseProtocolError("channel closed");
    const frame = decodeProtectedRecord(record, this.receiver);
    if (frame.kind === "text") return decodeUtf8(frame.data);
    // A one-chunk record decodes into a fresh buffer of exactly the frame's length.
    const { buffer } = frame.data;
    return buffer instanceof ArrayBuffer &&
      frame.data.byteOffset === 0 &&
      frame.data.byteLength === buffer.byteLength
      ? buffer
      : frame.data.slice().buffer;
  }

  /** Clears both keys; later calls throw. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.sender.clear();
    this.receiver.clear();
  }
}

/** Wire bytes a frame of `plaintextBytes` takes once sealed. */
export function sealedByteLength(plaintextBytes: number): number {
  return protectedRecordByteLength(plaintextBytes);
}

/** Largest plaintext whose sealed record fits in `wireBytes`; -1 when not even an empty one does. */
export function maxSealedPlaintextBytes(wireBytes: number): number {
  let low = -1;
  let high = Math.max(0, wireBytes);
  // The sealed length only grows with the plaintext, so search for the last length that fits.
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (protectedRecordByteLength(middle) <= wireBytes) low = middle;
    else high = middle - 1;
  }
  return low;
}

/**
 * Client side. Send `message1` as the first frame; pass the daemon's first frame to `finish`. The
 * channel it returns keeps using `primitives` for its records.
 */
export function startE2eeHandshake(
  daemonPublicKey: Uint8Array,
  primitives: E2eePrimitives,
): {
  message1: Uint8Array;
  finish(message2: Uint8Array): E2eeChannel;
} {
  const noise = createNoiseInitiator({
    remoteStatic: daemonPublicKey,
    prologue: E2EE_PROLOGUE,
    primitives,
  });
  const message1 = noise.writeMessage(EMPTY);
  return {
    message1,
    finish(message2) {
      if (message2.byteLength !== E2EE_HANDSHAKE_MESSAGE_BYTES) {
        throw new NoiseProtocolError("handshake message has the wrong length");
      }
      // An empty payload authenticates the daemon: only the holder of the pinned key derives `es`.
      noise.readMessage(message2);
      const keys = noise.split();
      return new E2eeChannel(keys.send, keys.receive);
    },
  };
}

/** Daemon side. Throws a NoiseProtocolError when `message1` was not made for this daemon's key. */
export function acceptE2eeHandshake(
  daemonKeyPair: NoiseKeyPair,
  message1: Uint8Array,
  primitives: E2eePrimitives,
): { message2: Uint8Array; channel: E2eeChannel } {
  if (message1.byteLength !== E2EE_HANDSHAKE_MESSAGE_BYTES) {
    throw new NoiseProtocolError("handshake message has the wrong length");
  }
  const noise = createNoiseResponder({
    localStatic: daemonKeyPair,
    prologue: E2EE_PROLOGUE,
    primitives,
  });
  noise.readMessage(message1);
  const message2 = noise.writeMessage(EMPTY);
  const keys = noise.split();
  return { message2, channel: new E2eeChannel(keys.send, keys.receive) };
}
