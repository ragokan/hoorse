//! The secure store of headless runs (`nsh test`): the fake `"hoorse-secure-store"`
//! ([`nsh_core::fake`]). Only the headless driver installs it, before the app starts; an app never
//! does. From then on every value is kept in this process's memory, so no headless run reaches the
//! Mac's login keychain, whatever platform it plays. `backend()` still names the platform's store,
//! so the app runs the same code as on a device and only what answers differs.
//!
//! A test reads what the app kept by name (TS `app.fake("hoorse-secure-store", "items")`):
//! `{ "<service>/<account>": value }`.

use std::{
    collections::BTreeMap,
    sync::{Mutex, MutexGuard, OnceLock},
};

use nsh_core::{JsonValue, fake::Fake};

/// The name tests call the fake by.
pub const NAME: &str = "hoorse-secure-store";

type Items = BTreeMap<(String, String), String>;

/// `None` until the headless driver installs the fake.
static MEMORY: OnceLock<Mutex<Option<Items>>> = OnceLock::new();

fn memory() -> MutexGuard<'static, Option<Items>> {
    MEMORY.get_or_init(Default::default).lock().unwrap_or_else(|error| error.into_inner())
}

/// `f` over the kept values when the fake is installed, else `None` (the platform's store answers).
pub fn with<R>(f: impl FnOnce(&mut Items) -> R) -> Option<R> {
    memory().as_mut().map(f)
}

/// The fake the headless driver installs.
pub struct MemoryStore;

impl Fake for MemoryStore {
    fn install(&self) {
        // What an earlier app of the run kept is gone, as a fresh data directory's would be.
        *memory() = Some(Items::new());
    }

    fn call(&self, method: &str, _args: &[JsonValue]) -> Result<JsonValue, String> {
        match method {
            "items" => Ok(JsonValue::Object(
                with(|items| {
                    items
                        .iter()
                        .map(|((service, account), value)| (format!("{service}/{account}"), JsonValue::String(value.clone())))
                        .collect()
                })
                .unwrap_or_default(),
            )),
            _ => Err(format!("the fake {NAME} has no method `{method}` (it has `items`)")),
        }
    }
}