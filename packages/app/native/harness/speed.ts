// The native crypto's speed loops, shared by the harness app and crypto.test.ts.
import { HoorseCrypto } from "hoorse-crypto";
import type { E2eePrimitives } from "../../../client/src/e2ee/primitives";

/** The AEAD record sizes measured: [name, bytes, rounds]. */
export const AEAD_RUNS = [
  ["1KiB", 1024, 2000],
  ["64KiB", 64 * 1024, 200],
] as const;

/** MiB/s of sealing then opening `rounds` records of `bytes`. */
export function aeadSpeed(primitives: E2eePrimitives, bytes: number, rounds: number): number {
  const key = crypto.getRandomValues(new Uint8Array(32));
  const nonce = new Uint8Array(12);
  const none = new Uint8Array(0);
  const record = crypto.getRandomValues(new Uint8Array(bytes));
  const start = performance.now();
  for (let i = 0; i < rounds; i++) {
    nonce[0] = i;
    primitives.chacha20Poly1305Open(key, nonce, none, primitives.chacha20Poly1305Seal(key, nonce, none, record));
  }
  const seconds = (performance.now() - start) / 1000 / (rounds * 2);
  return bytes / 1024 / 1024 / seconds;
}

/** Milliseconds per X25519 shared secret over `rounds` runs. */
export function x25519Ms(primitives: E2eePrimitives, rounds: number): number {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const peer = HoorseCrypto.x25519PublicKey(crypto.getRandomValues(new Uint8Array(32)));
  const start = performance.now();
  for (let i = 0; i < rounds; i++) primitives.x25519SharedSecret(secret, peer);
  return (performance.now() - start) / rounds;
}
