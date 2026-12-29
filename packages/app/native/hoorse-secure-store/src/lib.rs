//! Secrets kept by the platform: the saved hosts' passwords and route headers
//! (src/core/native/secure-token-store.ts `TokenStore`). NSH's `Storage` is a plain
//! `storage.json`, so these never go there once this module is linked.
//!
//! - iOS and macOS: a generic password item in the Keychain (`SecItem*`, service and account).
//! - Android: AES-256-GCM with a non-exportable key in `AndroidKeyStore`. The sealed value goes in a
//!   file of the app's own `filesDir`, bound to its service and account as associated data.
//! - Elsewhere: every call fails, and TSX keeps using Storage.
//!
//! Every call is `async` and runs on NSH's blocking threads. Headless runs (`nsh test`) get a fake
//! that keeps the values in memory instead (fake.rs). A package has no fake (`cfg(hoorse_fakes)`,
//! ../fakes-build.rs).

#[cfg(hoorse_fakes)]
use std::sync::Arc;

use nsh_core::prelude::*;

#[cfg(hoorse_fakes)]
mod fake;
/// What a package links in place of fake.rs: no fake is ever installed.
#[cfg(not(hoorse_fakes))]
mod fake {
    pub fn with<R>(_: impl FnOnce(&mut std::collections::BTreeMap<(String, String), String>) -> R) -> Option<R> { None }
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
mod apple;
#[cfg(any(target_os = "macos", target_os = "ios"))]
use apple as backend;

#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "android")]
use android as backend;

#[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "android")))]
mod backend {
    /// A headless build here (GitHub's Linux) has the fake in the Keychain's place.
    pub const NAME: &str = if cfg!(hoorse_fakes) { "keychain" } else { "none" };
    const NONE: &str = "no secure storage on this platform";
    pub fn get(_: &str, _: &str) -> Result<Option<String>, String> {
        Err(NONE.into())
    }
    pub fn set(_: &str, _: &str, _: &str) -> Result<(), String> {
        Err(NONE.into())
    }
    pub fn delete(_: &str, _: &str) -> Result<(), String> {
        Err(NONE.into())
    }
}

#[native_module("hoorse-secure-store")]
fn native(registry: &mut Registry) {
    registry.module::<HoorseSecureStore>();
    #[cfg(hoorse_fakes)]
    registry.fake(fake::NAME, Arc::new(fake::MemoryStore));
}

/// Secrets in the Keychain (iOS, macOS) or sealed by the Android Keystore.
#[module]
pub struct HoorseSecureStore;

#[module]
impl HoorseSecureStore {
    /// The value kept under `service` and `account`, or null when there is none (on Android, also
    /// when the Keystore key that sealed it is gone, as after a restore to another device).
    pub async fn get(service: String, account: String) -> Result<Option<String>, String> {
        if let Some(value) = fake::with(|items| items.get(&(service.clone(), account.clone())).cloned()) {
            return Ok(value);
        }
        run(move || backend::get(&service, &account)).await
    }

    /// Keeps `value` under `service` and `account`, replacing what was there.
    pub async fn set(service: String, account: String, value: String) -> Result<(), String> {
        let kept = fake::with(|items| {
            items.insert((service.clone(), account.clone()), value.clone());
        });
        if kept.is_some() {
            return Ok(());
        }
        run(move || backend::set(&service, &account, &value)).await
    }

    /// Removes what is kept under `service` and `account`; nothing kept is not an error.
    pub async fn delete(service: String, account: String) -> Result<(), String> {
        if fake::with(|items| items.remove(&(service.clone(), account.clone()))).is_some() {
            return Ok(());
        }
        run(move || backend::delete(&service, &account)).await
    }

    /// `"keychain"`, `"android-keystore"` or `"none"`.
    pub fn backend() -> String {
        backend::NAME.into()
    }

    /// The system this module was built for (`"ios"`, `"macos"`, `"android"`, …). `platform.os` can
    /// differ: `nsh test`'s headless runner plays iOS with the Mac's build, whose Keychain is the user's. A
    /// headless build on Linux (GitHub's) has only the fake, and answers as the Mac.
    pub fn built_for() -> String {
        if cfg!(all(hoorse_fakes, target_os = "linux")) { "macos" } else { std::env::consts::OS }.into()
    }
}

async fn run<R: Send + 'static>(f: impl FnOnce() -> Result<R, String> + Send + 'static) -> Result<R, String> {
    blocking(f).await.map_err(|error| format!("the secure store's call didn't finish: {error}"))?
}