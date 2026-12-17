//! Android: `Activity.moveTaskToBack(true)` on the activity the surface shows in, and the
//! local-network permission through `nsh::permissions`. `presenting_activity` answers only
//! inside a function that `run_on_main_thread` runs on the UI thread. Only the system's
//! `Activity` method is called, so no app class or jar is needed.

use nsh::{
    jni::objects::{JObject, JValue},
    permissions, presenting_activity, with_env,
};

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

/// Runs on the UI thread (`run_on_main_thread`). Whether the activity was started by the device's home app: the
/// activity's referrer, `android-app://<package>`, is the package the default `CATEGORY_HOME` activity belongs to.
/// Only then does Android's own Back at the task root move the task to the background (the system checks that the
/// home process launched it: `ActivityClientController.shouldMoveTaskToBack`); any other start (a notification, a
/// link, `am start`) finishes the root activity. Reading the home package needs the `<queries>` entry in this
/// crate's Cargo.toml. `Ok(false)` when the surface has no activity or anything is unknown, which keeps the app's own
/// Back listener.
pub fn started_from_home() -> Result<bool, String> {
    with_env(|env| {
        let Some(activity) = presenting_activity(env)? else {
            return Ok(false);
        };
        let referrer = env
            .call_method(activity.as_obj(), "getReferrer", "()Landroid/net/Uri;", &[])?
            .l()?;
        if referrer.is_null() {
            return Ok(false);
        }
        let scheme = env
            .call_method(&referrer, "getScheme", "()Ljava/lang/String;", &[])?
            .l()?;
        let app_scheme = JObject::from(env.new_string("android-app")?);
        if scheme.is_null()
            || !env
                .call_method(
                    &app_scheme,
                    "equals",
                    "(Ljava/lang/Object;)Z",
                    &[JValue::Object(&scheme)],
                )?
                .z()?
        {
            return Ok(false);
        }
        let package = env
            .call_method(&referrer, "getHost", "()Ljava/lang/String;", &[])?
            .l()?;
        if package.is_null() {
            return Ok(false);
        }
        let main = env.new_string("android.intent.action.MAIN")?;
        let home = env.new_object(
            "android/content/Intent",
            "(Ljava/lang/String;)V",
            &[JValue::Object(&JObject::from(main))],
        )?;
        let category = JObject::from(env.new_string("android.intent.category.HOME")?);
        env.call_method(
            &home,
            "addCategory",
            "(Ljava/lang/String;)Landroid/content/Intent;",
            &[JValue::Object(&category)],
        )?;
        let manager = env
            .call_method(
                activity.as_obj(),
                "getPackageManager",
                "()Landroid/content/pm/PackageManager;",
                &[],
            )?
            .l()?;
        // MATCH_DEFAULT_ONLY (0x10000): the home app the system uses, not every app that could be one.
        let default_home = env
            .call_method(
                &manager,
                "resolveActivity",
                "(Landroid/content/Intent;I)Landroid/content/pm/ResolveInfo;",
                &[JValue::Object(&home), JValue::Int(0x10000)],
            )?
            .l()?;
        if default_home.is_null() {
            return Ok(false);
        }
        let activity_info = env
            .get_field(&default_home, "activityInfo", "Landroid/content/pm/ActivityInfo;")?
            .l()?;
        if activity_info.is_null() {
            return Ok(false);
        }
        let home_package = env
            .get_field(&activity_info, "packageName", "Ljava/lang/String;")?
            .l()?;
        if home_package.is_null() {
            return Ok(false);
        }
        env.call_method(
            &package,
            "equals",
            "(Ljava/lang/Object;)Z",
            &[JValue::Object(&home_package)],
        )?
        .z()
    })
    .map_err(|error| format!("the task's start couldn't be read: {error}"))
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
