//! Build script shared by hoorse-local-daemon and hoorse-secure-store (`build = "../fakes-build.rs"`): sets
//! `cfg(hoorse_fakes)`, which compiles each crate's headless-test fake (src/fake.rs) in. A package leaves them out, so
//! no packaged binary holds a fake Mac or a fake keychain.
//!
//! NSH gives an app crate the same Cargo features in every entry point (`nsh test` and `nsh package` take none of
//! their own), so a package is told by its Cargo profile: `nsh package` builds release runners with
//! `--profile runner` (`web` for the web runtime), and OUT_DIR is `<target>/[<triple>/]<profile>/build/…`. Every other
//! build keeps the fakes (headless and device tests, `nsh run`, `nsh check`), so none can fall through to the real
//! keychain or daemon. scripts/check-package-fakes.mjs fails a package that still has them, whatever NSH does here.
use std::{env, path::PathBuf};

fn main() {
    println!("cargo:rustc-check-cfg=cfg(hoorse_fakes)");
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("cargo sets OUT_DIR"));
    let parts: Vec<_> = out.iter().collect();
    let package = parts.windows(2).any(|pair| pair[1] == "build" && (pair[0] == "runner" || pair[0] == "web"));
    if !package {
        println!("cargo:rustc-cfg=hoorse_fakes");
    }
}
