//! Moves the app's task to the background on a Back nothing in the app consumed. NSH's own default for that press, `BackHandler.exitApp()`,
//! calls `Activity.onBackPressed()`, which on Android 12 and later finishes a root activity whose task
//! did not start from the launcher (a notification, a link, `am start -n`): the state is lost.
//! `moveTaskToBack(true)` keeps the activity, its task and its process.
//!
//! JS calls it through src/app/platform/leave-app.ts. It resolves `false` when there is no activity to
//! move, and the JS side then falls back to NSH's default. The module also answers the local-network
//! permission (`ACCESS_LOCAL_NETWORK`, "Nearby devices") through `nsh::permissions`, which JS asks
//! through src/core/hosts/local-network-permission.ts before dialing a LAN or tailnet host.
//! Only Android links this module
//! (`nsh.json` targets `["android"]`); elsewhere the function answers `false`.

use nsh_core::prelude::*;

#[cfg(target_os = "android")]
mod android;

#[native_module("hoorse-android-task")]
fn native(registry: &mut Registry) {
    registry.module::<HoorseAndroidTask>();
}

/// The app's activity, moved to the background with its task (Android).
#[module]
pub struct HoorseAndroidTask;

#[module]
impl HoorseAndroidTask {
    /// `moveTaskToBack(true)` on the activity the app shows in, on the UI thread. Resolves `true` when
    /// the task moved, `false` when there is no activity to move.
    pub async fn move_task_to_back() -> Result<bool, String> {
        move_task_to_back_on_ui_thread().await
    }

    /// Whether the home app (the launcher) started the activity, on the UI thread: Android's own Back at its root then
    /// moves the task to the background and plays the system's back-to-home animation, which needs the app to have no
    /// Back listener there. `false` for any other start and where there is no activity (off Android).
    pub async fn started_from_home() -> Result<bool, String> {
        started_from_home_on_ui_thread().await
    }

    /// The local-network permission's state ("granted" / "denied" / "default" / "undeclared"), or
    /// "unavailable" where the module is not linked (off Android): "granted" below Android 17,
    /// where the permission does not exist yet.
    pub async fn local_network_permission_state() -> Result<String, String> {
        local_network_permission_state_impl()
    }

    /// Asks for the local-network permission with the system's prompt, resolving with its state
    /// once the user answers (as `local_network_permission_state` above).
    pub async fn request_local_network_permission() -> Result<String, String> {
        request_local_network_permission_impl().await
    }
}

#[cfg(target_os = "android")]
async fn move_task_to_back_on_ui_thread() -> Result<bool, String> {
    run_on_main_thread(android::move_task_to_back)
        .await
        .map_err(|error| format!("the task couldn't be moved to the background: {error}"))?
}

#[cfg(not(target_os = "android"))]
async fn move_task_to_back_on_ui_thread() -> Result<bool, String> {
    Ok(false)
}

#[cfg(target_os = "android")]
async fn started_from_home_on_ui_thread() -> Result<bool, String> {
    run_on_main_thread(android::started_from_home)
        .await
        .map_err(|error| format!("the task's start couldn't be read: {error}"))?
}

#[cfg(not(target_os = "android"))]
async fn started_from_home_on_ui_thread() -> Result<bool, String> {
    Ok(false)
}

#[cfg(target_os = "android")]
fn local_network_permission_state_impl() -> Result<String, String> {
    android::local_network_permission_state()
}

#[cfg(not(target_os = "android"))]
fn local_network_permission_state_impl() -> Result<String, String> {
    Ok("unavailable".to_string())
}

#[cfg(target_os = "android")]
async fn request_local_network_permission_impl() -> Result<String, String> {
    android::request_local_network_permission().await
}

#[cfg(not(target_os = "android"))]
async fn request_local_network_permission_impl() -> Result<String, String> {
    Ok("unavailable".to_string())
}
