/**
 * The X25519 and ChaCha20-Poly1305 operations the encrypted route channel runs. There is no
 * default: every caller passes its own. The iOS and Android app passes its platform crypto
 * (`packages/app/modules/hoorse-crypto`) and no JavaScript implementation, because BigInt X25519
 * and JavaScript ChaCha are slow on Hermes. The web and desktop app and the daemon pass
 * `nobleE2eePrimitives` (noble-primitives.ts, `@hoorse/client/e2ee/noble`). Every implementation
 * must give the same bytes: `failedE2eeKnownAnswer` (known-answers.ts) checks one before the app
 * uses it.
 *
 * Secret keys are not drawn here: the channel draws them from `crypto.getRandomValues`. The
 * channel checks every result's type and length before using it (noise/), so an implementation
 * that returns something else fails the handshake or the record instead of corrupting it.
 */
export interface E2eePrimitives {
  /** RFC 7748 X25519 of `secretKey` and the base point 9. */
  x25519PublicKey(secretKey: Uint8Array): Uint8Array;
  /**
   * RFC 7748 X25519. For a low-order `publicKey` an implementation may throw or return 32 zero
   * bytes; the handshake refuses both.
   */
  x25519SharedSecret(secretKey: Uint8Array, publicKey: Uint8Array): Uint8Array;
  /** RFC 8439 AEAD with a 32-byte key and 12-byte nonce: the ciphertext, then the 16-byte tag. */
  chacha20Poly1305Seal(
    key: Uint8Array,
    nonce: Uint8Array,
    associatedData: Uint8Array,
    plaintext: Uint8Array,
  ): Uint8Array;
  /** Reverses `chacha20Poly1305Seal`. Throws when the tag does not authenticate. */
  chacha20Poly1305Open(
    key: Uint8Array,
    nonce: Uint8Array,
    associatedData: Uint8Array,
    sealed: Uint8Array,
  ): Uint8Array;
}
