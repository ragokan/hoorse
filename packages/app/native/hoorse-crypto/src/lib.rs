//! The encrypted routes' primitives in Rust (`E2eePrimitives`, packages/client/src/e2ee/primitives.ts):
//! RFC 7748 X25519 (x25519-dalek) and RFC 8439 ChaCha20-Poly1305 (RustCrypto), the only implementation:
//! JavaScript's ChaCha20-Poly1305 ran at about 0.4 MiB/s in QuickJS, and every byte of a route crosses it.
//! It also inflates the daemon's compressed text frames (`inflateText`): JavaScript took about 35 ms per 2,048-event replay.
//!
//! The functions are synchronous, as the contract is: NSH runs a non-`async` module function inside
//! the TSX call. Bytes cross as `Uint8Array` both ways (`Vec<u8>` is NSH's `Uint8Array`, copied), so
//! TSX inputs are never written to. TSX uses the module only after `failedE2eeKnownAnswer` passes
//! (src/core/native/e2ee-primitives.ts).

use nsh_core::prelude::*;
use hoorse_crypto_core::{inflate_text, open, seal, x25519_public_key, x25519_shared_secret};

#[native_module("hoorse-crypto")]
fn native(registry: &mut Registry) {
    registry.module::<HoorseCrypto>();
}

/// X25519 and ChaCha20-Poly1305 for the encrypted routes.
#[module]
pub struct HoorseCrypto;

#[module]
impl HoorseCrypto {
    /// RFC 7748 X25519 of `secretKey` (32 bytes) and the base point 9.
    pub fn x25519_public_key(secret_key: Vec<u8>) -> Result<Vec<u8>, String> {
        Ok(x25519_public_key(&secret_key)?.to_vec())
    }

    /// RFC 7748 X25519 of `secretKey` and `publicKey` (32 bytes each). A low-order public key gives
    /// 32 zero bytes, which the handshake refuses.
    pub fn x25519_shared_secret(secret_key: Vec<u8>, public_key: Vec<u8>) -> Result<Vec<u8>, String> {
        Ok(x25519_shared_secret(&secret_key, &public_key)?.to_vec())
    }

    /// RFC 8439 AEAD: a 32-byte key, a 12-byte nonce; the ciphertext, then the 16-byte tag.
    pub fn chacha20_poly1305_seal(
        key: Vec<u8>,
        nonce: Vec<u8>,
        associated_data: Vec<u8>,
        plaintext: Vec<u8>,
    ) -> Result<Vec<u8>, String> {
        seal(&key, &nonce, &associated_data, &plaintext)
    }

    /// Reverses `chacha20Poly1305Seal`. Throws when the tag does not authenticate.
    pub fn chacha20_poly1305_open(
        key: Vec<u8>,
        nonce: Vec<u8>,
        associated_data: Vec<u8>,
        sealed: Vec<u8>,
    ) -> Result<Vec<u8>, String> {
        open(&key, &nonce, &associated_data, &sealed)
    }

    /// One compressed text frame (src/core/hosts/text-frames.ts): its DEFLATE `blocks` over `dictionary`, the last 32 KiB
    /// of the socket's earlier text, as the `length` bytes whose Adler-32 is `checksum`, which the frame's header gives.
    /// Throws for a frame that does not read back to exactly that.
    pub fn inflate_text(blocks: Vec<u8>, dictionary: Vec<u8>, length: f64, checksum: f64) -> Result<Vec<u8>, String> {
        inflate_text(&blocks, &dictionary, length as usize, checksum as u32)
    }

    /// What serves the calls, for the app's one `[e2ee]` log line.
    pub fn provider_name() -> String {
        "RustCrypto (x25519-dalek 2, chacha20poly1305 0.10)".into()
    }
}
