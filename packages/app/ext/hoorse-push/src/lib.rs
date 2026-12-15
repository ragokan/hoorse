//! Android remote push for Hoorse nsh.
//!
//! Firebase Cloud Messaging is `nsh-extra`'s push provider (`nsh_extra::push::PushProvider`): TSX
//! registers with `Push.register()` and hears `Push.on("token" | "press")` from `nsh-extra`. The Java
//! glue (`android/java`) asks FCM for the token, hears token refreshes, and shows the notifications
//! Expo's push service sends in Expo's Android payload format; a press opens the app with the payload
//! as the intent's extras, which `nsh-extra` reports to `Push.on("press")`.
//!
//! Elsewhere (iOS, the desktops, the web, headless runs) the entry sets nothing, so `Push.available()`
//! is false.

use nsh_core::prelude::*;

#[cfg(target_os = "android")]
mod android;

#[native_module("hoorse-push")]
fn native(_registry: &mut Registry) {
    #[cfg(target_os = "android")]
    android::install();
}
