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
    let key = Key::try_from(key).map_err(|_| "key must be 32 bytes")?;
    let nonce = Nonce::try_from(nonce).map_err(|_| "nonce must be 12 bytes")?;
    Ok((ChaCha20Poly1305::new(&key), nonce))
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

    // Bytes made by other implementations: the primitives by @noble/curves and @noble/ciphers (the TypeScript side of
    // the routes, packages/client/src/e2ee/noble-primitives.ts) and the text frames by the daemon's own compressor
    // (node:zlib, packages/server/src/server/websocket/text-frame-compressor.ts). They were taken before the crate
    // versions moved (x25519-dalek 2.0.1, chacha20poly1305 0.10.1) and still read back after: a dependency upgrade
    // that changed a byte on the wire fails here, where an encrypted backup or a connected host's route would fail
    // for a person.
    const X25519_FIXTURES: [(&str, &str, &str, &str); 4] = [
    ("19b2e031fd6201b5a46f5ec8100d9cbe87b09e2b8d0c87e4e416befb9201e4c7", "f83c8ab4ef378d50647a2941ae77ebd4bb3663826585c6f7e4cb705e3af5de77", "471ef02db5d71e20a7e8f5afdb3b20cc3f438037c7d40a04742df7109eacf54b", "ac059a2da5a4d812ab09b9cb2168e21c4c56b7ed6a14f9c0a86943ddcdec5e43"),
    ("2b20ed501303b228fe84f3cfefd654992a6dba1a33fd4827ce7b62d3001aac72", "804ec4eaf829920624ba801572aab8c122c7e3b7983a04754fed7a2f9d30ee3c", "86f1f6934a5c307ec7b86abc9067b2309cfafc79a4abba5733c619ced75a941c", "46bd1c2a9fb552f18ffb13efc1d4e05face7762ab33032196ad161355af3a425"),
    ("7dcd39b06ae4a2db98d9c7160ddf4cb40c6a164a192f48aaf92046eaae73b45d", "796b0f9a35fe5c45de42c4ac8a4813db6ac4e6eb33b3668d07c52c385be57156", "880c7a475b522729067b08204ebb24cf4ba653fb34eea65bd036ce60e0adfc12", "d8b0ad79138d32bdadca95feba31005fa93e38c70a9c45eefbdf65e5a1b14276"),
    ("10bac54f0006d2cf726edb9d6b28850f2ea7b2b93fa0886d63066a419d0dfd88", "e69618b30f55aaecb2b243e76477fa6bb28510de830f16ce432b2bd48212d634", "a05f47bcf45f200b6a2e37283e17bb56e167c93345a7e1e7a571cd0ac73c6435", "6920701dca02abfa015424ffb32f982e8e6f116b2b466b332a00b66bd2b7b75c"),
    ];
    const AEAD_FIXTURES: [(&str, &str, &str, &str, &str); 5] = [
    ("e2e7912ed66742028d442f6509b2fdab90258f68a65108710d2bcfd8cbe685f4", "23f61056990f92d3f2267280", "", "", "94591901ae53a598073b262d1d92cf73"),
    ("316e51b09a5b15f8b1a2e12a3a35195c3a4a61e1f4559e4dec08f375e759c46c", "e87bb58633e2ab574c42c9b4", "", "f7", "b358a987c98e3cce5c5622c85f1dd2811b"),
    ("9073b039ff4d9f55033c15cf5163e76cdb26272fd7292c5cb951877733c10d45", "3bddd3c804492c4602eaad43", "e9e32881ae98b30684ada115", "df07873274c937223557c7e758558ac751a81446d2733a26d11a0f6d8141e75e56cd567d04e1318f80e18b97fd72b8d9ef764cd90b131c5b43ac3a64cde6fc371ca3f658e509fa8c1b7b1ed6f29eb57ade5454fc93c3cd21064e36eb6a9ae2a0338965c416419419052582a536da83ab1c422baf6c", "7b20bfd2927e14240dee1a7d47cd22b1eeb227b1a648e148f0383edb3cac4db2ec237a83342cfe9d489ae7fff9c159fa0c6676ff858307ce5e54c455259e754a17acffe227827626ea04b2c0175a8766a2e124ce57197ff3e7b858c9a86f8829e1eef9a7c17cb7e9cad350445db58b3cca5ed5148fe254b10e9027d1376b16e39104eae42c"),
    ("834f7619000202575e98999a80a5bf9689fe3640e0b504cb26216cab41d3f294", "53a05b7bc39daa93321d2350", "86b54a67e237e3caaab9f3af828ebd8a4f4ac50d", "34c2d02e9509e12016733c579c9465874a4120a5848d72e4eecc9eb86d9228d624b4d5307744a8fc0a99e5aec24410f8c21aeed06e3081696ad90f379baa1cee24756a836950ff290e8e1e54f8c44bb94ac44b4a68a4203df6b71006d9919f5734078f266b2ce6a62254e74b3e1316c9e23e381572e850629365a2242749b210546944187dd75d7247e940919433712a8a87b5308cfb0fd73fe2c39385d15518849a8a5b9f53648f7b4f2928fa225ddb42a1c29ab6df5e9bfb307451f3288871c49c5feed19ffbfcbf85a20f71e2d8db0a8b5f55f1923db0c74eb56072504b19146dc4d014ba23b8138aac45f772e32ce3448c5f3b16ac14a33b86bf00479e12750fb90366a6dac5776045cc8dd17ecccbce49ba956aabc98ff9e76d9e0f815be5813e85c8612121eb066ea33301a9bdc3279765ff8d3ace8b86d86c4ca7f5f365c253583aedf8ce6f7b27c9e90164fecb51745f7981592297e459bb0a0ef8dcf5d4f87bbc495fcb03c17040afd0af8ee34be1aa034509c7b4126b59d8468b1595b62ded4e745617a8d6490685708a6f0b14de459dd848bce00f0c48b64eae9d4567f3b0f070ddb45cbcb21d6bdff6a043ae6b2f473c17001cdd3d86a425617605e948c3a23cf4a12072ab84621ff1208b18886a026f7695687bfe15a3cda49ed53a2d2565d79cddf4f7353a682f7cf1e45135f4cc736579c4e84ff4b1447717b65ca2d83743d36ad84d4e417e0e97114c5b72cfa647e4ae30263022cf8cdae0a64ea7da197e9a46cc73f798a4be4282c43440fa90eaf333ac33a1a1fda4cef8a60f3c2d0b8af173d068303eda3e7d434cde9d748a5e92073811a2703b8b5161b6a161d00d66d8f0e42ef935208d4853e4588a3f94a2c22cd5bf348e8943641ad60316c21f114fbc09c3527b76ada3b48ca1075aaeb581a1813c55fde7cb072206345c05418d56d93d293b12dc9c8f6544bb14c4d899d0653d8a06bb55223a7b4636319873d9ed46815fb4f9535c0a650ca5b17f134caf7a09a847cad44afd239607967ab6f41502d564be2fd9ec15b6e55ede895dd01edee59518296241501cf7a98bad08e0cc0f393a57b66f4bb056cde89be4b7241d93d15379d700093365671b102f6a9b136bade0808d157bdb47c541e98f2147ac98cde06ad6aea1a7fde75c2502dc27ea18315539b3cb7b9688cd6bc6899b3bcbecd93eeb256c08aae6776eca255e835115c59b822a914ae118e56533d425ff7b91f66cfdc33a403d1f1750ff97f0ae48616ab05bf067eabcf90d2e306fbf92ba8622699eb2184860a7c701c55a92aacffe1e96c4074d59282a45c8bd5969f689ca5e37cff0061f138087831a6d4476e6ebe24cbd6e449923aa8d32da942429e85faad5907f05c756a857d4ffcf07118e27", "8eafbc45f7a796a9ceebf1661759a99d3cfec30a2556d5e1bd5b5f436e823336cfac44c693c6b9ffb6f2d042f92557cfc0f98b3213ee58d0bc30671ff6d2474b11052e2a34f7830cafca6163ff320cb7a6890ce89ca55c7016228028dd50f9381f9bd5e832765c909efea3a49ebe1579642d21bfc2d72a2e0cf1c9ebb0da6dcf5dddd88fd0ba8b43bd1fdd9771b607efd7e306aa261a05f2607b86c3c26f35bdca1529fe1ea7c8ae673852274869ec0b6cbaa7739d8101d83aeb49efd4af37b14a19593072e0ce4803d8bdaca5e9dbe83a19a1bfce904072b8bfbcd97f9e42b43c826acb08bdeb9365ce9a444ef8074012468cb9c9514cb06159d0c416a5b80001fb125912e6bcc556319fb81802e30bef52b3391089b1eb07d9a8266bf276cc3a5960026c365b66a87f29b83cdfc1be2f512250feafd07d7d40b226f8daa75fc50e4cd1513e6a60f6b196562eb861e5d84dfb567f61f24b7c583404aee81aa78e0975f53bc92261ab8ec648ae3656649c37f15086573d92447a5e0c8a40335f66309cb893c222f1c81f132bcb237b63a06e582af62cb236dc11653603af140f599a4f36667a7f97c7c653afaf2b9e0d053346bda961609f8fba31dc133a213ee3fcf29e42a48384bf2b103cb5bb013d83a83d90806e7cbdeb0f89d51c3d4419be3493e551c0ab342c8a203cae909cc8488795a1ed351564ef77758051fd79b7d8be25fa93fd269b2e437c695751c705eae1b919b135ee7f82522e2898d115e1ffa6675b61293a1b323500d4fd64c4e903a2dc0ef7f877c09951243b2eb237a11d712a524235a31945f8c495a5cb798c2b8108e16fb51918cecd0eda13c55916824dbeb94be6ce3a9f136bf1e0ab03b4623bc91cc363c18f8f1b91d2592805317f8cc93ee59c786d0706d515cfd52365d143c338c4aea530a4433c5bff6c7aead5368d4b8a6ea96409273aef6aa409c501f66bfbafd1420758139de216c33e23b7b560db57140f815e0bfe6bf73cac4409468d6e6c557fe51a585640c8214cd96cd044704689163a89b7651d73ec8d33dff2d0284da96c1a68d6c8542efd1550364b6f7471686aa68010d931d2e1eae131328f519f6afb4e89dfa5c8bf30a759ee6a603f4fe8a6bb8127fb4504f11b9019380bc5b6c90cb1a02ef08b5786f0fb3059640903d039ec79ba3a0a99cb01a9465f6b746ef803bc9648ac7d0fca35fc87e983a7154932cb2cf0e60058fd42fd50f2b6c7579fca621d25728e419c19e392dce3ba4f9b76572f8bc66a1cf16d0c6eacc5fffa53198186e6c868e9ea8e178ebfe3fa0221f22c6940cc68858b763d4a41afebb0af7f76c1de02d006bf87f052b2f26681273d6c40c5d132809615ca8160ca075d6cdac4dc8309bd86d75d6772ad6c82f2a70850002d06f78f6e91d8c3ea164a33bc154d"),
    ("b6d147244aa9ae7be66b871eee2dd7430642e15e133e292138f67482d97dc5b4", "9a27602b6088c99b4e75c4f9", "c80156", "787280c28c31868cea28e87984bbb88c908e4d09828638740cc64e9224b2a465fdee8d330b5f9e800228a90ed7adc4e3bd92424228bcb8afcd4ef8ef9eac1804d17a6b34da9d85036b383b337aafa0ca3aa6080b1f02077adde672dc69b65c34f61719c6f8eb3d1624589de86cc14b4106cb9d64655827d53e8ebb5984d06ff36bc396e76749c5b92c88ce2eafe3c74823ff034dfcbe16c1ef46d566eefa53422f7fe49825b71cec85c8d003421513df904339c6e335d63cef0ebf03a9350621444b02d9343644af2d18a16824582e074c973ed019bb664740e77830b37f8a90a827efaa93c43b022679435d57aa1abe59fb1469a051c5e2e0cf02ed0ed9de8f5d13ad0b416203e56fe9b5e2d90cd505b56fba9277f7f50dd1c75b3bb943011e620f3afc40109b590769f6f7ac7e61dc62f32f4b9dadf5c812cf8518b3bdf53db61b987d8fce025cf0f9089ccf00bd435f8775941473c413a2e77f85fe47b9ed5b38c68f2d9c3aef2999ead14192e83aab2c8a6dda4964ee830f488299e14c2c5064c3301c7a4212b1499b970434e4c148e070d6f12fd35ab447e20f838bb0fb94a091615a6819c58a091dec17e6b0d835a426cf58261355348f4c2cbe46e35a29ec2f22e967c108b2d96ed179a94b807178ab590e2c23e005e885d94810e7490d489c73c87538db2bba90462c7bb7b7fe5c0172154202fb25508f1623eabbc842b4da54f693803ef4aa824b2e5df27eda50271b6c68b2a696c868e44ed45ed7c730e7c575c198320caa43e0814ffed507541c54129e32e157501241c8ced2769bbcc5c644ff7fb575bad5052451dabc8468e21d09e481ac67e88c2e93d816a6c0597358624d37c82eda37ba16638533508d77764f3aa107c890d5abaef229653505f079d1abbf6b360a68005985013a6dc1dd5fe6a090f37948efb8181c0db4f9c13e2a8f19169e8f4a6ad5ecb74dd1da0513d8cd17506e7910d955d357c0930e8d5c6b9e983e61379a3b3acefa68f9965918e2039de079cae99282dda144027269493cfd2635b430fbdd2f014c54b0a3bdee7b8a333f146ad11c3f38fb98012755079dabc4fd97796b4fb483ae0ff7ff3194a461d96f3f5bc9758de365bb902c51948eaa72950b11eb90c956209bceacb5095d878f6ffa9cd19f6adddfafaf805df20ff930fc0efa7ba26e79a2f735a9494fa6fe553e452ce999d72869735f257a202197fe34a1331b84a3eb34222cf5ee647fc42bde200d1162d4c303069e1aa61dc286dc3cc4bbcb3569aed61eb392a24ae8db114d8c3e49fc61adad6a6d5ee2ebf3c4ca1377948bb7bec188eaca7f6600e142088d87be91667ee8689dccf32e89b453c9bbbabc5b08a3234b8572bb3a856bf80e9d128fea9f2b7232a1bbd78af60532d7328d353c2a18d61df1a9481edb84ff247c2daf52a9684d0c753a0cf634e660f57af0fe2c1c1dd8ff2c702412012d564a2cd820ca823678f6184991724157df2392e4162cddb22bf138c75116f666fc80ac13e1522c93f2f08ce865fe1f58ae6179677f3c6fd7cef314aece2abc2ff3c6fbdef1eaa680bdfad0188a9bcdeaccaf317a385cd18cc005bf259a4f5188391c1b395292effdd814e3d7ff474a0b3b0db91d408c02d203273b2cb783b771d0820a25034a090a423ec726c30398bcf97b105099cc04a7965987c324c7edeab7f9caa00312f3a7fd797a05d8cfb6fd08fa3813411cd50c789ca2ebe01bf2f4ed7f5aab54ebacd407c3fe743caba3ce67882f663a7d7701abee8ea2ed7fc88d7415b946f4d33691621d5273f197612f1526f74983ede9862d5049e949f36eb64bbbe971e5cb8fdf0d877502f693ee2014d48fbd1b6d2a9b00c2d5c0f677e36f7171e92c26d3b9bc070169214a9f4ca16392f6c004fd3c4023443127f30b29b8e837b877b6ebb329528b2dd1efbc7ab301602e533d9d1e7595d65c1e3fb03e91ae0d585297137c26ed25c010e4e87754f03e3676c54dcf3b587858a5dc6424fac5f3c7bec84b16b3d7cf24df282445852e2c0d299e0d51906b2a24bcc928daf32cea07b9489380d0128a573ebd70e346bd2bb56cc6dda275cdedbf6405fc5f7de2f0174419ecb97d9c545b2da1cc50979c392c3f3fbec4ea80bf2b9b92e0b596e906f65f3954c3ba772e2facd6388e78ca5774a208aeb6ef82a166626ed4db3f402ca60aaacc9c88a218d2bb5bb49be949858c9620ae7784d59372b99bd8d078e66226456b5446e51c12465a2f4079ea18c3731989be09a978954ea018ec9641dda875107becc0d2e71c8a8a54dd277c36112b2c42de6b5e6aa7f917e4112b9a23fe956bdc94094f02369d49c989a49da56fb3cf4a0e9ca4adc9751e01459183ba6484578d4c235c6c6081988d45f24e63dd0a02a34e9e7940fbc1b56e89c7fca1db44d28d140df9279b3477a211108f725c32c54b9e6fde223edcdd2addcc06d761d4dddeedc62631e5b8e606edfd60d1ea291844ff11d35590c8943741a29f5ef733787ed550e38c3f0ce5bbd9bbc17f88f1fb8d6f8358d7f283db93b548c8359d63a36fcda93137a92f74c0d548b27e36896f25efc46daa640fb24039bd815b53635eb0d5d30e3123239314e1a633cdf4f0720e7fd612cde66b193dcd03cad21932a940edcd7b7cade743b9fed4456bc22805471fb8473f789610897218a398efd2842115967817477a82ae2ad1e65aa03028cfcf690d021a92972626fe0cafd541f0524d300501f1de51f2669f17988e07dba88feb6215cc5eae13eab40516cc81ebd2959a223cac11b087b23dd8278daf1ed05f3c47778ff9564fbe398fccd29176a3eed3cfc676159f6b0eaa29069b26f149405ebc2a61658ddca28fa8d3e87091c356dd0ca150e91ea07ae80a34b96e54123050c12c43a054b896b5512a0e203c34ceb6dacc3a8c2d25f6f57bb3e786482a3011567f35acabe59aaa8ad044a077f5566037463400ccf982d37c82256dcb9340a37b2237889262ae7053c78aef4205eeda24113e44fc1e1f810ea07325de4c600530144933092ed305ac0de00f9d669623a12c5857bb93cbfe2f0fd1ad8154903676576baf104b076b95a446fe89174e3dae96823b0a57874ce0cd3f04b4add0384bea9dfba7b84ba10e8bbdbe041716274b51bdeee96c536a21dcbe2c77552009b0cce016cf749fa618c1434e0f68efe0785b077258d02f57f23b4c23ca4e81aba5ff32028681037cb148d9adaa08d76a35b661c657851b1553e9eaebad97f11d2a8194bdcddd7722da1f7fddd5f9cfc38361cbe9e68a17a244e89883212f715e3f540649a48afb97934535dd903ad7ed605b45dd05de2300c53756ea24180170e47788a50b878fdddcbcfbacdbcaefe7cda6cfa1b583402ed7d52422b751a15219e91ad002d334f2b582d14cb6ab17b0ca416934f4786c2b78c4022adad95103dfacbccc8970e8d81e99b7bb22dc4f4a572b1398c3bca8f9a902f0018db2118534bf6e98a05dac8e1700aefb1d5c97b47466cecb2251f4976a91efa9d0dae1d61921313348998013a1b6b40ba82df0ed21f098cf11355004bb70fd20a353c2f88ed4039f7f266469babdcaeac34d58f75ecb72a3906abc429c9e1b68061cb2ea93d6e5da4602588f6314f09a6ebed0d02cf65c469fef384f0d1d4980fa34b2ab2829d7e69d2f5c849cba261aa97f587a897056ba3ec3c42d0eec87677d9dc23d4dccd9c284ac704a65b16c69748ff0f4763b60fe6ee861dba00ad51f9056e29f02beeb6dfb7895dfbef7c289cff0983df3567a112d5d0d58c17933a7335e12d048010de90295c945a78e2878bba1505700c0a4f57c21c9a67237a1fe66b752d21d943f3599020d7b20759f3836a118419d7bdfa85b3695c4b3462026295fa2a382768250c1be61802aab25c841f2f1faca85292cca9a71b184a5ae1d7c58034577a9d43c78cbc556c332bb27dc92d98487e08380c94f5d6fe5534ce55fa173b7fc2b36f7bf2739fcec0961570783d1ddd58beda3585459fcd652fa7dd339f3f811fea88396d4bd71a52f1757c2c4d907b285679777a8655a57a1b8e4d622830ab6212adffdd151b7eea6dd260d54f1011fd0f15b274d8288693f861c695b23eceb93bc0af41df6ccc76cb3c6e83519ca1c6b8bee6642ae850a2e64248ce3d39db1565e067bbaaab23083993554665164a95535523586ea533b6c52fb3fbc931f066910d292a76e6829ea90754fe699cec690f085941b36f1fcfb51a382e46370ebcbd36d3ae342edb3a09685dab7f207731aba8983ff925e4dda5f1a555d4492607ea5d971702643cca7ac64f5d75a11b0f5945d0234fe9c2e087d62b826348465808714384c1a6975fed214a048d2ea7e207e0011b97aa99f87ab7aac3e3445fad379208f791e5eaea40894db095a94db9a7874b08d0687a056e9612fa744d71f767bfc76f63224779b4ee3a619f20ec86582b8e0b2a3353274371942606439d4688da7edc257b9d0e1a403017a9a5745809ccb9f274fb253e395a1e568946a1aabaf23f4df8b1fb9780af2ed2b527152eac6afeeeb0b0004a103f818c1d46cef3ee16f8b4ccf55325f81b2682b1a5befa50162cd00d71e45b08220db69243d5420248ab308235a3c950742737cf3141caf4be63c64b30b160f10172e6285df495376766a158730d51c9da10e1cdb9ed90aa53a3b199fc977bdaedf11abf551ced5d831b171fbd6fef343d1390dd3f727b50f5dca1e9b5668bc5c7785437592e3a84abd881e7f4bb719f9d1f44edb2104af8951e972a7b4e90b1ade882c05a488cbcc19ef1b13910090bfa03fdef31b71fa13159917c4e2fba9e8161b65a586bd3d5e44e667b8a6d95695401abf1be46e95ada8d80cf0df9c98c61e3eed5537830000406d046c8c426d7baf86f0537efb7f570ca7502cadcdd6b4f5f1c615b9d813b20c84f130423bd472ef81709be818ba123f06e5784b8e65b39d34eee50abd7575a72c2d04c7c58a78ff0c41f421c544dc43f5c9d4b8df44c1140767c62c3228471363bae81dde918ede27615c2b021fb61774fe40f6c072df5c6a30b61e372a294e2a96dc4387e8b48ed2d2d404d04aa0ba8383bc0331f10d745e48b6dfcc7d1b5a81c3e038c08eea0e0d935cae2dc49a2e225748e132c04b5be1b1c671f1201d366840f4fe8985305dd8a3f4281a8fa472527ce58fc4de9913f46ae6d3a6122fe1df0c1993e2cb867d33049c7197aabe8511f1910ce54df79b97721604ec55515de6294df9cb62ec6c1fb5548ba414e86960b54d5a960b65f2cacb5606c1e883a97d96912f4449632c9ab51c7541cf231c3fca1978d71ae41a8d73a6d726cac6c4a552e5344e7fe9bca506f52e6ed96da0ae2ef565a8797211e06c07791bfd18b05c5f490ae7067f1b40a6ddb82b34c7f4ade3e123092710d9c3b577eba07f7a6ba3bbbdb010dd254b6b97d51179df31173ce8ddb0fa26be71374df72cb552ecf77a684125c903db4b26d8dd3b56d9ab0b5b3ce90e7b757cd83a36873e5a756e53e165d56b127aa11a7168f535c32435cf0be1063c8d134a10cd6f27208fe7007ed8b17a80eb4077ba4c491dfec0bfcf624ad632392e022818f0f7d7d155aaa27a5f4e2e6654575d29b87a55984da979c6191a6e075f4016efa3d09753aabd5446763bf21c4dbe5469b3fa9d026ae434f978afbaa520cf1597e6f867a48f1f17e11e77c6a1d7745a793ecbf63b176efefd6793161271ae230eb97148c604d2e94d5504aaf7f07b705859eb5e455449d8d1e6", "d50f392d2b46fb4e7e06177c3a301ab6981657a5ee73ebfbe024f85b26fca2f3c03ced5a7de736bc453ea294e49c557d354291c1b9908da030f1664fca4d186590ed5e16cbfaf469dc11e336c3296a972556bac5d5c75a2f60d57560c53dd62c38b705327ab81b64912b2d57e99031d65c23e46ea866bdc9c5ce9aecdbcf8d7817f37cd493b1dca6739480169e507f427de3f065533e8041bbef8be4dc2dd024de0d6e5a4df947304726932c5736645eff9303cecb630e09afa5e54e9f58f741099277ae08aa03d918c1250c1ba76262ab0703b1bb4827c8051a923163cc8c41eaaa623fde18e586f61530c05b0eb8e41b6fd350baf461a80c1c9dc3036c7f1f530955c62ca19ea478e06e9fa8f3180fc79bf2deea45c023e7c1fced4469340a1eb0b2063758e4efe80e8d1397e0f5cb720716c923fdb13ad91117236296e28f5c8001c2bbfa00e470648be8847bedc1262031f1c89fe0e40cc4e27c19dc6f691afdeba55e254cb3751690ca14ae6b0ece3cc95a6e73a460e1391d60ceca67b788cd096a8f96609c9956e46ee0a21b96f6e7801ea0bdb81bb61def589bba93926ae189e7b184f6cc5ab75075bdc47a4c8bff3df5e3203639d3ac1001c62e07d30cac0d15cb44512ceb391705f7d7e85f592866b1e64db63819ef64e3271ec601c468be3dd34d4b41bc1546b0408e4c5ab56ed3e60728b2281f0d8db635c68c6b5dcba539c63884a2d7f072d72ef9e8122869724f779ecc7225fd817ab16f6b02ce6abcd3d739e8dc094ede8f647341bbfd4484d4588c3be0a26cd11975680141a0566a8b60fa568b48b6feea71d3e4b3a12cce7764a31b2a16feb80a0d960d5d33105be13c4c284040d8ba4ccbe00f209d2ba4998d89acfc7c91a33864364ab9e8305ae52fa64fe4d058794641301c7b53d23361409d0d587d3335b96b09e2cfce2a2da92460b2263768f5ddf7e07cfc49f600db33240289bee9d40da1fce5e0720c80ff09445e8b2bad02d3317d82fa452ddda8687f953f8ef918d0a24c73901a02ceee3b56f7e49ecab5a3b6fc300990ef84f73848eaedc777c86ca494e55188f4415690be246ef46f11a31851183833238a50abd346d6087c76f026bc2a62a13e3972d3b58fdbd7f2149ad97ee46054044959dbe760b8e4a2b618a70dd1e545cffa4a36fca29000b59289aa2db8f90dda15fd91331b8cffa67db94897df60cb25ba2024a1bbfb55af9556c2d4f21f7694799386b304d7d63f9277428d05d63975c912db38a18143d8dc9c04b0f01716b2afd0906f3450ad959ca8b510b3910a7e75cb72f88fba9e1db464aff13e3d1f2f4de7b47018840d0aa6ca08d27c7c159aa948414f7f1870862930024eef24ac69d5513689b00c84da56d11233a7eb01b67fd2c7d1519431ed565bfc916e7efc73b49ea713e3a63588d3729cec521239da015965e92b62f334875a0cbe82a3a9e99bde044de85cca7eef8b3d598df3ebe82ba60b89ceaa2030e68d24e9203357db448815b9e989532249ce88f542041462f933b39948c3bdc94af5286c7f7768e0ace8fc19068f865697316cede39dfc5d15459343fd987df656a7a9fac9ab055b7c14110fc78efe854c7753de33dc4c20fb220fee6a80d74e313a99ad48f6bd07083c59e7b215e912a6f5bbaf8cef54df0ce82cea9a3db29155b33e2425959d4429c6d96a9b13c3573ab8877366d3f99cae97f7cb3c023c2a1ad1ef7da02668b0df5f1b57285a00f8d38af22edea87dbbdbe7d3e460d720820785221543752e3d2028dd7050dd577c948bf15f6a60ae44fa9d3e2679036336be47e5570bd046a2ccab083af63e3709c579f459880af05fb1a2c748b51080115a67ea5ee3cddf7965e937dcedd565760b135ce7bf25e9d66567f9f7e520106bd4b78ad4976a3e5e95e3a425d065fde65b296f36923106daeddced46965a56546536f158cc33f1c7fe8a910a296961cacf9a2e999b073526a7da7e87ef3629d1e07007c4ca9212a079c8158c29da2a76382bf9c25bc84c5bc6da9f3c16af64acdbb9196f6881a6a31b2a8a7b8f83d9f91e23c9ad0c60282d7e74f182e3576ccc908000e415a1b93ae43ddf0c2194f6c3deaa41010c6c1a69da36e27380eac338fc2dcb4d7c7169f9d784b8e9513ef7546efe09bed84dcf5593f8cec0dc7b9c40cdaf98471773eb6e5bf2af19eddeaa2dc257ff7f033718ac668bc6e2bd905701f3eb1b70f3c72a581c54176332bd8daadaf6474d831e1592b3d6120ba50d915b881445c93f6d88af4683b8223afeab279d57f11cc310c6195d42ed6d72d03604caf1331183473587d5822d49e6bb57945a7eb27d6730ed8c73b2ab9554f0c0ea55549909906e48e4890b0b7e3fd683de6aa723821116bbc2eda794993fce14e3cbe11db4adfeb27e9f4c565c63ba99c7889b42a392e0807cffe19e4d86a79f9eae2e79b03c0c680c3a99576a9fb9e101dbb3b17f28558e5c10043d7173aa069d6de362db6f8796c333ae58c379caf19b6eda301e89e4fc061723a9883039d68b3f6c1df42625ea34de11c86dfafd76a13a9d88bb699c81e53c9f71eb41105a4604542c2de70d62528ba1171ff746da8e933b7d840cda041b499d6641f1810938c23cf258f12c9ab135de1ea7f7d49461112e88dff65b7a1e399a82dfdee9f5f1e43d2335634354318525fa4747a6fee6d6cf8d381d85b293ff3d5a10bd70176bf156d9df5d12e0f4196a1ce27d6a4afe60b672b7705b6f1dcfa3f12ee29e1009788d95c18ee3039875f5bfee86da8d9e80e57b93f367da21483cde0e93f5b20ea4dc9052966be7a23911f94c2b6d19f6f7a1a7343b6d919bb6d546bc77d7ad98ba8d25420a4f475182d5960b0403ea71957843a1f43c2042f1ca536645187bc207d7e9a8f6692a869c3bcf19f67b03cb778c600585662492bfd29548d8b14fe372640b5df15e66d5a089088a753af4927c85f2d5e94cd53604a98ed61c14e70e36fde598fccda57b2aa5df9659b1e2d86d5287161e0179107cbeb2175765cbe40cfda0da5f7f5d2cfe4afc2b63a8ac655c01af7d6ab7db4a210bfcc02c58398435d63934e5348d7de678b595a4f522c36b0d542ab70ed544a9a6dd9d148465710f053caebc98af07b7165daacfb68ca8c06f5bae7ef105eaa655374bf94de7bbf7122f86ec90913555d0c4d6747d96d4407d7f684d4c37bf1a8fb311359e06818c5127d33890efa3b9d707d38497d38cbe41a26dad5c8055daf91ecb83e5523d34fd0f27fedc1ffc4d24c00cf40f81af4ec9e2ac88d79dfda2e07de78a5a6a27e0172b73dcb82864ec43bd97cd556aa87510960e41626ee5fd49a159d1f74da97b5d1624f660150fd788c95d3c4d9c7000c50bb6008bd1602873a71f939e979ca91ac594883fe36515242a07cdef7dba8fd29e48e5a432f66cb13816f4aeb73b345abf8477a1f672e24368e6a0ee40cf941257f859055e1bafb1c90fb452b205c880a48cd62176159e110813a32031b7ab385140c8df2ad2bacf76664333778bc70829921d4ba2069be1f5a256d1538a5c250868d6e9df0a44578b44f6727db28332f36c3c8ed79973b10a936b27254ec2fa77fab70ac3f046d878cf45feb0064d2a167bce84a8d8d6e6d54184bf50c7bc452203766e28c5c150c2916fb210cde383c68e1157aa5b116b702b8949892a3e4634251177a33d566a643eca6b6b653e213a17e9a8f15ebec759b2ff0606e0f53fe060fe0c9a824b64e260d100fea9c5d57e5c84e7a0a254eb6706028d323f243ca04e1729e30b5c524e94ff4052df317a3bdf0599d56509d058586fea6fdd4ff40cb643ac37f93dca65d52605a753afa7334498659b24789d6233f534e41651030c3cb0d98136abb768def7d7633537fd873064d209d716bf4c371557358b3431dea5e4a99bdffcf127858b17d1a9f577a82116197107696eedef462edcfff352149b83acef8a93ae3c8ed0337b9df9f4b2a1873384dd210da777c4195985b0008b10257cd08157b2407bcee0d57d6b49438f253b1651472636014c140311ce4823f1b9e1ef36fa6e1dc95a3a5838b509e2a4b5d74bc2f64030c22b2bf0c6c27263de23755a4972b3a45935abd9d3abe79b8c842f83f43afe54193236f75624537e70c8b287ce221f841e7c1cd5944716a6aac5679bc80d01cb32ea9392458069b2cde1cf4e19030243b1272fa8aad92eb1f44b8a5759e061619ca55e9d716a549a1818731355c511e72b58890da2954bd7c61ce524176a4957fe7155d558c6b0a79ab3505b4d453755791b58ed98362b37a3d8c063be114944d4487af6b1c774a9d6a616f5c32b41b5fb2d9062ba0079bcb5916580f92851402e2acb66d4102e67fa8826fdd4843bb19b8e2cbddbd0afdbae5a6b4f35b572464024594d71fffd83394f9a5f7900c80dd8984d2208f98e0a4e183618bcfce5ae684d4d15ff421200b219d23186e257ac7750799f6a1a03d44f3856ec3f37ce0e4c3609a88222a67b79dafb057d82ff9c2c8b60c45551cad49f301feb0f1e844286e671259b9c5c590f7776f2ac601e9779c09bcadf7ad5b3f2bf5aca2f26e64b624465e139fbeb300c55cdf3915a3369ceba3933803c634ca4aa2bfbe830a4cd4f003aeeda88c739b23fe9e133f0d179d81feb43a1275ff5ea8ff6ad62faada89d312f0588b9d32423313a2399c746592dbd5d1e62e394bc89d7b043fdd5dd4411e932495b14d2578c28a794dec7bb8126254574eb19ad2541d59bd119a11aa39b89118b44aee53b1e977ca15d6fe05beb3c06ed8849ec5d1c9511d57f5e4ff3941c05e700cbe04371bab8230169f39a9db4eba844b5cc62ee4bf517b472378534795d71aafef74166900e34dc305aba3645603e5ad415622b3dc92585ee0d630564fdddad1fc0f3203ee170d1509de12edb82db6f42e21889d4e4b842bf805d3067f3ec6cc4657a67ab3901f564398fe6d4d470a55beef1dee7e5da7a5cda77996c9a11f7e7f2b7cd2c05052fb4a829ecb27b8bbd58ac35cf298ffdd24440c6844adae462e4c089f6c2e25752f30c0393f9636340ad89980d272580b3a1a3412eadb06133ff2b98568f2c678691b99f5fd40d6b4ac4d73f8934aa10db027ef57fc24fee10872b523bb0fe8b4b3d9bff9311c8a3ef2959659ea44667204669e32a5a5f4935c2b25c61a58df36d07c9271f6bdf4f41f5e4a7db68f5df9753a38254adcff1406cac8aa4da90c4c1a4cd6ea57bdb7d93a5fa3b23f51c3758cfbe213dc8c006e2afcdf4711974a298737bfa8c87facc85c72752fd60f62ed5bb2d03bd712f344a76d5bf8b22f3a35a44f11e46afae06d4d222f724114e8c63ba9642cce4e9b7105105c802296921a8671d09b23a8ddfbb7d6c5959b209744abe333c20f4e14aa4bb6ade65b961b275d0c84b902772d3f604f53e9c858494c80eee199398d71844f18aaf4f96102908f23ae1e974de16e3510b3455b0460a09812257f6534809a2e846ecfdf014540d1ea2aa17af17eaf976aa4bff7d22af4700dfed71103c63823a1ecd589cd3636276989cf2b8f012cfbd2ac08f8dae645ca5db9f8d68f857ddab03fd157b013be2ed1d686b030547fbf1493b1c693dc110a8ee78ed31137db399bce13282b742ff556e71f4908bb06375fc705ab77349a0a4bb732cad5c162fefe23aec5e0a0bfdf634ae553260f7746d642a371041c204e3c5ee74320bd3278a0d6df546afbafa95cb2e9ad95ec752602284e34b4dbb9952d97995b2c3f4636d6dae9f221b1b5e59908017d3264cde9a998892e577"),
    ];
    const TEXT_FRAME_FIXTURES: [&str; 5] = [
    "2000000027f5450c58aa562aa92c4855b252ca48cdc9c957d251ca4c51b232d451ca4bcc058be6e71715a72ad50200",
    "2000000e2ad39f5dc1822b4b49cd294954d2512a49ad2851b252cac92f4acd55c82c282ecd5518658fb247d9a3ec51f6287b943dca1e658fb247d9a3ec51f6c8612bd50200",
    "20000001d235a5e4b2c2d5534c4e4c3bbc52e1c3fc097d0aa3cc21c454aa0500",
    "2000008cba57ed5fadecd7210100000002a02ffef4bb370c342ee0feccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccff4e07",
    "20000002ea78471851aa562aa92c4855b2524a49cd294954d2512a49ad2851b252425695929f935fa4302a322a327445946a0100",
    ];

    #[test]
    fn reads_what_other_implementations_wrote() {
        for (secret, peer, public, shared) in X25519_FIXTURES {
            let (secret, peer) = (hex(secret), hex(peer));
            assert_eq!(x25519_public_key(&secret).unwrap().to_vec(), hex(public));
            assert_eq!(x25519_shared_secret(&secret, &peer).unwrap().to_vec(), hex(shared));
        }
        // A low-order public key gives 32 zero bytes, which the handshake refuses (HoorseCrypto.x25519_shared_secret).
        assert_eq!(x25519_shared_secret(&[7u8; 32], &[0u8; 32]).unwrap(), [0u8; 32]);
        for (key, nonce, aad, plaintext, sealed) in AEAD_FIXTURES {
            let (key, nonce, aad, plaintext, sealed) = (hex(key), hex(nonce), hex(aad), hex(plaintext), hex(sealed));
            assert_eq!(seal(&key, &nonce, &aad, &plaintext).unwrap(), sealed);
            assert_eq!(open(&key, &nonce, &aad, &sealed).unwrap(), plaintext);
        }
        // The frames' texts, as the daemon sent them, each read over the last 32 KiB of the ones before.
        let texts = [
            r#"{"type":"hello","id":1,"name":"hoorse"}"#.to_string(),
            format!(r#"{{"type":"delta","text":"{}"}}"#, "lorem ipsum ".repeat(300)),
            format!(r#"{{"type":"delta","text":"{}"}}"#, "caf\u{e9} \u{1F40E} ".repeat(40)),
            format!(r#"{{"type":"delta","text":"{}"}}"#, "lorem ipsum ".repeat(3000)),
            format!(r#"{{"type":"delta","text":"{}"}}"#, "lorem ipsum dolor ".repeat(40)),
        ];
        let mut window: Vec<u8> = Vec::new();
        for (frame, text) in TEXT_FRAME_FIXTURES.iter().zip(&texts) {
            let frame = hex(frame);
            assert_eq!(frame[0], 0x20);
            let length = u32::from_be_bytes(frame[1..5].try_into().unwrap()) as usize;
            let checksum = u32::from_be_bytes(frame[5..9].try_into().unwrap());
            let mut blocks = frame[9..].to_vec();
            blocks.extend_from_slice(&[0, 0, 0xff, 0xff]);
            let dictionary = &window[window.len().saturating_sub(32 * 1024)..];
            assert_eq!(inflate_text(&blocks, dictionary, length, checksum).unwrap(), text.as_bytes());
            window.extend_from_slice(text.as_bytes());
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
