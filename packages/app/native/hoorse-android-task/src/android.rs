//! Android: `Activity.moveTaskToBack(true)` on the activity the surface shows in, and the
//! local-network permission through `nsh::permissions`. `presenting_activity` answers only
//! inside a function that `run_on_main_thread` runs on the UI thread. Only the system's
//! `Activity` method is called, so no app class or jar is needed.

use nsh::{jni::objects::JValue, permissions, presenting_activity, with_env};

/// Runs on the UI thread (`run_on_main_thread`). `Ok(false)` when the surface has no activity.
pub fn move_task_to_back() -> Result<bool, String> {
    with_env(|env| {
        let Some(activity) = presenting_activity(env)? else {
            return Ok(false);
        };
        // `Activity.moveTaskToBack(boolean nonRoot)`: `true` moves the task even when this activity is not its root.
        env.call_method(
            activity.as_obj(),
            "moveTaskToBack",
            "(Z)Z",
            &[JValue::Bool(1)],
        )?
        .z()
    })
    .map_err(|error| format!("the activity couldn't be moved to the background: {error}"))
}

/// `android.permission.ACCESS_LOCAL_NETWORK` ("Nearby devices"), declared in nsh.json. The
/// permission was added in Android 17 (API 37); older versions don't have this runtime prompt.
const ACCESS_LOCAL_NETWORK: &str = "android.permission.ACCESS_LOCAL_NETWORK";
const LOCAL_NETWORK_PERMISSION_SDK: i32 = 37;

fn sdk_int() -> Result<i32, String> {
    with_env(|env| {
        env.get_static_field("android/os/Build$VERSION", "SDK_INT", "I")?
            .i()
    })
    .map_err(|error| error.to_string())
}

/// The local-network permission's state ("granted" / "denied" / "default" / "undeclared"):
/// "granted" where the permission does not exist yet.
pub fn local_network_permission_state() -> Result<String, String> {
    if sdk_int()? < LOCAL_NETWORK_PERMISSION_SDK {
        return Ok("granted".to_string());
    }
    permissions::state(ACCESS_LOCAL_NETWORK)
        .map(|state| state.as_str().to_string())
        .map_err(|error| error.to_string())
}

/// Asks for the local-network permission with the system's prompt and resolves with its state
/// after the user's answer ("granted" where it does not exist yet, as above).
pub async fn request_local_network_permission() -> Result<String, String> {
    if sdk_int()? < LOCAL_NETWORK_PERMISSION_SDK {
        return Ok("granted".to_string());
    }
    permissions::request(&[ACCESS_LOCAL_NETWORK])
        .await
        .map(|mut answers| {
            answers
                .pop()
                .map(|state| state.as_str().to_string())
                .unwrap_or_else(|| "unavailable".to_string())
        })
        .map_err(|error| error.to_string())
}
