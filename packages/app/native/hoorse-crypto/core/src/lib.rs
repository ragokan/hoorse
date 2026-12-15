//! The primitives of `hoorse-crypto`, in a crate of their own: NSH's generated workspace builds an
//! app's nshm crates at `opt-level = 0` in development builds (`nsh run`, `nsh test`) and their
//! dependencies at 3, and RustCrypto's generic AEAD is compiled where it is instantiated. Here it is
//! a dependency, so ChaCha20-Poly1305 runs optimized in every build, not only in packages.

use chacha20poly1305::{
    ChaCha20Poly1305, Key, KeyInit, Nonce,
    aead::{Aead, Payload},
};
use flate2::{Decompress, FlushDecompress};
use x25519_dalek::{PublicKey, StaticSecret};

fn array32(bytes: &[u8], what: &str) -> Result<[u8; 32], String> {
    bytes.try_into().map_err(|_| format!("{what} must be 32 bytes"))
}

pub fn x25519_public_key(secret_key: &[u8]) -> Result<[u8; 32], String> {
    let secret = StaticSecret::from(array32(secret_key, "secretKey")?);
    Ok(PublicKey::from(&secret).to_bytes())
}

pub fn x25519_shared_secret(secret_key: &[u8], public_key: &[u8]) -> Result<[u8; 32], String> {
    let secret = StaticSecret::from(array32(secret_key, "secretKey")?);
    let public = PublicKey::from(array32(public_key, "publicKey")?);
    Ok(secret.diffie_hellman(&public).to_bytes())
}

fn cipher(key: &[u8], nonce: &[u8]) -> Result<(ChaCha20Poly1305, Nonce), String> {
    if key.len() != 32 {
        return Err("key must be 32 bytes".into());
    }
    if nonce.len() != 12 {
        return Err("nonce must be 12 bytes".into());
    }
    Ok((ChaCha20Poly1305::new(Key::from_slice(key)), *Nonce::from_slice(nonce)))
}

pub fn seal(key: &[u8], nonce: &[u8], aad: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, String> {
    let (cipher, nonce) = cipher(key, nonce)?;
    cipher
        .encrypt(&nonce, Payload { msg: plaintext, aad })
        .map_err(|_| "seal failed".into())
}

pub fn open(key: &[u8], nonce: &[u8], aad: &[u8], sealed: &[u8]) -> Result<Vec<u8>, String> {
    let (cipher, nonce) = cipher(key, nonce)?;
    cipher
        .decrypt(&nonce, Payload { msg: sealed, aad })
        .map_err(|_| "the tag does not authenticate".into())
}

fn adler32(bytes: &[u8]) -> u32 {
    let (mut a, mut b) = (1u32, 0u32);
    // 5552 bytes is the most that keeps both sums inside a u32 between reductions.
    for chunk in bytes.chunks(5552) {
        for &byte in chunk {
            a += u32::from(byte);
            b += a;
        }
        (a, b) = (a % 65521, b % 65521);
    }
    b << 16 | a
}

/// One compressed text frame (packages/protocol binary-frames/compressed-text.ts): its raw DEFLATE `blocks`, which end
/// on a block boundary, read over `dictionary` (the last 32 KiB of the socket's earlier text) into exactly `length`
/// bytes whose Adler-32 is `checksum`. A frame that claims more text than its blocks can hold is refused before
/// anything is allocated (DEFLATE expands at most 1032 times).
pub fn inflate_text(blocks: &[u8], dictionary: &[u8], length: usize, checksum: u32) -> Result<Vec<u8>, String> {
    if length > blocks.len().saturating_mul(1032) {
        return Err("Compressed text frame claims more text than its blocks can hold".into());
    }
    let mut inflater = Decompress::new(false);
    inflater.set_dictionary(dictionary).map_err(|error| error.to_string())?;
    // One byte more than the text, so a frame that holds more of it overruns and is refused below.
    let mut text = Vec::with_capacity(length + 1);
    inflater.decompress_vec(blocks, &mut text, FlushDecompress::Sync).map_err(|error| error.to_string())?;
    if inflater.total_in() != blocks.len() as u64 || text.len() != length {
        return Err("Compressed text length mismatch".into());
    }
    if adler32(&text) != checksum {
        return Err("Compressed text checksum mismatch".into());
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(text: &str) -> Vec<u8> {
        let text: String = text.split_whitespace().collect();
        (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap()).collect()
    }

    #[test]
    fn rfc7748_x25519() {
        // RFC 7748 §6.1.
        let alice = hex("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a");
        let bob = hex("5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb");
        assert_eq!(
            x25519_public_key(&alice).unwrap().to_vec(),
            hex("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a")
        );
        let bob_public = x25519_public_key(&bob).unwrap();
        assert_eq!(
            x25519_shared_secret(&alice, &bob_public).unwrap().to_vec(),
            hex("4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742")
        );
        assert!(x25519_public_key(&alice[..31]).is_err());
    }

    #[test]
    fn rfc8439_aead() {
        // RFC 8439 §2.8.2.
        let key = hex("808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f");
        let nonce = hex("070000004041424344454647");
        let aad = hex("50515253c0c1c2c3c4c5c6c7");
        let plaintext = b"Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.";
        let sealed = seal(&key, &nonce, &aad, plaintext).unwrap();
        assert_eq!(&sealed[sealed.len() - 16..], hex("1ae10b594f09e26a7e902ecbd0600691").as_slice());
        assert_eq!(open(&key, &nonce, &aad, &sealed).unwrap(), plaintext.to_vec());
        let mut forged = sealed.clone();
        forged[0] ^= 1;
        assert!(open(&key, &nonce, &aad, &forged).is_err());
        assert!(open(&key, &nonce, b"other", &sealed).is_err());
    }

    fn random(seed: &mut u32) -> u32 {
        *seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        *seed >> 8
    }

    /// The frames a daemon would send (TextFrameCompressor): each deflated over the last 32 KiB of what came before.
    fn frames(texts: &[Vec<u8>]) -> Vec<(Vec<u8>, Vec<u8>, u32, Vec<u8>)> {
        let mut window: Vec<u8> = Vec::new();
        let mut out = Vec::new();
        for text in texts {
            let dictionary = window[window.len().saturating_sub(32 * 1024)..].to_vec();
            let mut deflater = flate2::Compress::new(flate2::Compression::default(), false);
            deflater.set_dictionary(&dictionary).unwrap();
            let mut packed = Vec::with_capacity(text.len() + 1024);
            deflater.compress_vec(text, &mut packed, flate2::FlushCompress::Sync).unwrap();
            assert_eq!(packed[packed.len() - 4..], [0, 0, 0xff, 0xff]);
            out.push((packed, dictionary, adler32(text), text.clone()));
            window.extend_from_slice(text);
        }
        out
    }

    #[test]
    fn inflates_a_sockets_frames_over_its_window() {
        let mut seed = 7;
        let texts: Vec<Vec<u8>> = (0..40)
            .map(|n| match n % 4 {
                0 => (0..random(&mut seed) % 70_000).map(|_| random(&mut seed) as u8).collect(),
                1 => vec![b'x'; (random(&mut seed) % 50_000) as usize],
                _ => format!("{{\"delta\":\"lorem {}\"}}", "ipsum ".repeat((random(&mut seed) % 4_000) as usize)).into_bytes(),
            })
            .collect();
        for (packed, dictionary, checksum, text) in frames(&texts) {
            assert_eq!(inflate_text(&packed, &dictionary, text.len(), checksum).unwrap(), text);
        }
        assert_eq!(adler32(b"Wikipedia"), 0x11e60398);
    }

    #[test]
    fn refuses_what_does_not_read_back_to_the_header() {
        let text = b"{\"delta\":\"lorem ipsum\"}".repeat(500);
        let (packed, dictionary, checksum, _) = frames(&[text.clone()]).remove(0);
        let ok = |blocks: &[u8], length: usize, checksum: u32| inflate_text(blocks, &dictionary, length, checksum);
        assert!(ok(&packed, text.len(), checksum).is_ok());
        assert_eq!(ok(&packed, text.len(), checksum ^ 1).unwrap_err(), "Compressed text checksum mismatch");
        for length in [0, text.len() - 1, text.len() + 1] {
            assert_eq!(ok(&packed, length, checksum).unwrap_err(), "Compressed text length mismatch");
        }
        assert!(ok(&packed, packed.len() * 1033, checksum).unwrap_err().contains("claims more text"));
        // Cut or corrupted blocks are an error, never a panic, and never other text (a flipped padding bit, or a cut
        // inside the sync flush's empty block, leaves the text whole, and the length and Adler-32 vouch for it).
        let mut seed = 11;
        for _ in 0..300 {
            let mut bad = packed.clone();
            if random(&mut seed) % 2 == 0 {
                bad.truncate((random(&mut seed) as usize % bad.len()).max(1));
            } else {
                let at = random(&mut seed) as usize % bad.len();
                bad[at] ^= 1 << (random(&mut seed) % 8);
            }
            if let Ok(read) = ok(&bad, text.len(), checksum) {
                assert_eq!(read, text);
            }
        }
    }

    /// `cargo test --release -- --ignored --nocapture speed`: the crate's own speed, no TSX.
    #[test]
    #[ignore]
    fn speed() {
        let key = [7u8; 32];
        let nonce = [0u8; 12];
        let record = vec![1u8; 64 * 1024];
        let rounds = 2000;
        let start = std::time::Instant::now();
        for _ in 0..rounds {
            let sealed = seal(&key, &nonce, &[], &record).unwrap();
            open(&key, &nonce, &[], &sealed).unwrap();
        }
        let seconds = start.elapsed().as_secs_f64() / (rounds as f64 * 2.0);
        println!("chacha20-poly1305 64 KiB: {:.0} MiB/s", 64.0 / 1024.0 / seconds);
    }
}
