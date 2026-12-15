import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import type { E2eePrimitives } from "./primitives.js";

/**
 * The JavaScript implementation: the daemon's, and the web and desktop app's, where nothing
 * faster exists. It lives apart from `@hoorse/client/e2ee` so the iOS and Android bundles, which
 * use only their native module, never import it. Frozen: every caller in a process shares it.
 */
export const nobleE2eePrimitives: E2eePrimitives = Object.freeze({
  x25519PublicKey: (secretKey: Uint8Array) => x25519.getPublicKey(secretKey),
  x25519SharedSecret: (secretKey: Uint8Array, publicKey: Uint8Array) =>
    x25519.getSharedSecret(secretKey, publicKey),
  chacha20Poly1305Seal: (
    key: Uint8Array,
    nonce: Uint8Array,
    associatedData: Uint8Array,
    plaintext: Uint8Array,
  ) => chacha20poly1305(key, nonce, associatedData).encrypt(plaintext),
  chacha20Poly1305Open: (
    key: Uint8Array,
    nonce: Uint8Array,
    associatedData: Uint8Array,
    sealed: Uint8Array,
  ) => chacha20poly1305(key, nonce, associatedData).decrypt(sealed),
});
