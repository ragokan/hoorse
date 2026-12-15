// Adapted from Apache-2.0 licensed code; see LICENSE.
import type { E2eePrimitives } from "../primitives.js";

/** Noise spec §5.1 CipherState for ChaChaPoly. Nonce is 4 zero bytes then 64-bit little-endian n. */

export const NOISE_TAG_BYTES = 16;
export const NOISE_MAX_MESSAGE_BYTES = 65535;
const MAX_NONCE = (1n << 64n) - 1n;

export class NoiseProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoiseProtocolError";
  }
}

export class CipherState {
  // Hoorse: the AEAD comes from the caller's primitives (../primitives.ts); there is no default.
  private readonly primitives: E2eePrimitives;
  private k: Uint8Array | null = null;
  private n = 0n;
  // Hoorse: a cleared state must refuse, not fall back to the handshake's no-key passthrough.
  private cleared = false;

  constructor(primitives: E2eePrimitives) {
    this.primitives = primitives;
  }

  initializeKey(key: Uint8Array | null, nonce = 0n): void {
    this.k = key;
    this.n = nonce;
  }

  hasKey(): boolean {
    return this.k !== null;
  }

  nonce(): bigint {
    return this.n;
  }

  encryptWithAd(ad: Uint8Array, plaintext: Uint8Array): Uint8Array {
    if (this.cleared) throw new NoiseProtocolError("cipher state cleared");
    if (this.k === null) return plaintext;
    const nonce = this.takeNonce();
    let sealed: unknown;
    try {
      sealed = this.primitives.chacha20Poly1305Seal(this.k, nonce, ad, plaintext);
    } catch {
      // Hoorse: as in open, the primitive's own error, and whatever text it carries, stops here.
      throw new NoiseProtocolError("seal failed");
    }
    // Hoorse: injected primitives must return exactly the ciphertext and its tag.
    if (!isBytes(sealed, plaintext.byteLength + NOISE_TAG_BYTES)) {
      throw new NoiseProtocolError("seal returned the wrong length");
    }
    return sealed;
  }

  decryptWithAd(ad: Uint8Array, ciphertext: Uint8Array): Uint8Array {
    if (this.cleared) throw new NoiseProtocolError("cipher state cleared");
    if (this.k === null) return ciphertext;
    if (this.n === MAX_NONCE) throw new NoiseProtocolError("nonce exhausted");
    let plaintext: unknown;
    try {
      plaintext = this.primitives.chacha20Poly1305Open(this.k, encodeNonce(this.n), ad, ciphertext);
    } catch {
      throw new NoiseProtocolError("authentication failed");
    }
    // Hoorse: an open that returns anything but the ciphertext less its tag fails before the
    // counter moves, like a bad tag.
    if (!isBytes(plaintext, ciphertext.byteLength - NOISE_TAG_BYTES)) {
      throw new NoiseProtocolError("authentication failed");
    }
    // Only a successful authentication advances the receive counter.
    this.n += 1n;
    return plaintext;
  }

  /** Reserves the next nonce synchronously so concurrent senders never share one. */
  private takeNonce(): Uint8Array {
    if (this.n === MAX_NONCE) throw new NoiseProtocolError("nonce exhausted");
    const nonce = encodeNonce(this.n);
    this.n += 1n;
    return nonce;
  }

  clear(): void {
    this.k?.fill(0);
    this.k = null;
    this.n = MAX_NONCE;
    this.cleared = true;
  }
}

/** Whether `value` is a Uint8Array of exactly `length` bytes. */
export function isBytes(value: unknown, length: number): value is Uint8Array {
  return value instanceof Uint8Array && value.byteLength === length;
}

function encodeNonce(n: bigint): Uint8Array {
  const nonce = new Uint8Array(12);
  let value = n;
  for (let i = 4; i < 12; i += 1) {
    nonce[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return nonce;
}
