//! FCM as `nsh-extra`'s push provider. The Java glue (`HoorsePush.java`) asks FCM for the token
//! and answers with a broadcast to the app's own package, which receivers registered here hear on
//! the UI thread: `TOKEN` (also each token FCM changes, from `HoorseMessagingService.onNewToken`)
//! and `FAILED`.

use std::sync::{Arc, Mutex};

use nsh::{
    jni::{
        JNIEnv,
        errors::Result as JniResult,
        objects::{JClass, JObject, JString, JValue},
    },
    receiver::{self, Receiver},
};
use nsh_extra::push::{self, DeviceToken, PushProvider};

/// The glue's entry points (`android/java/com/ragokan/hoorse/push/HoorsePush.java`).
const GLUE: &str = "com.ragokan.hoorse.push.HoorsePush";
/// The broadcast with a token: extra `token`.
const TOKEN: &str = "com.ragokan.hoorse.push.TOKEN";
/// The broadcast of a failed registration: extra `message`.
const FAILED: &str = "com.ragokan.hoorse.push.FAILED";

/// The receivers of the glue's broadcasts, registered at the first registration and kept for the
/// process, so a token FCM changes later reaches `Push.on("token")`.
static RECEIVERS: Mutex<Vec<Receiver>> = Mutex::new(Vec::new());

pub(crate) fn install() {
    push::set_provider(Some(Arc::new(Fcm)));
}

struct Fcm;

impl PushProvider for Fcm {
    fn register(&self) {
        if let Err(error) = nsh::with_env(request_token) {
            push::provide_registration_failure(&format!("cannot ask FCM for a token: {error}"));
        }
    }
}

fn request_token(env: &mut JNIEnv<'_>) -> JniResult<()> {
    listen(env)?;
    // SAFETY: NSH sets the process's application context, a global reference it never deletes,
    // when the first NshView is made, before an app's or a module's code runs.
    let context = unsafe { JObject::from_raw(ndk_context::android_context().context().cast()) };
    let glue = app_class(env, &context, GLUE)?;
    env.call_static_method(
        &glue,
        "requestToken",
        "(Landroid/content/Context;)V",
        &[JValue::Object(&context)],
    )?;
    Ok(())
}

fn listen(env: &mut JNIEnv<'_>) -> JniResult<()> {
    let mut receivers = RECEIVERS.lock().unwrap_or_else(|e| e.into_inner());
    if !receivers.is_empty() {
        return Ok(());
    }
    receivers.push(receiver::register(env, TOKEN, |env, intent| {
        match string_extra(env, intent, "token")? {
            Some(token) if !token.trim().is_empty() => {
                push::provide_token(DeviceToken::from_string(token.trim()));
            }
            _ => push::provide_registration_failure("FCM answered without a token"),
        }
        Ok(())
    })?);
    receivers.push(receiver::register(env, FAILED, |env, intent| {
        let message = string_extra(env, intent, "message")?;
        push::provide_registration_failure(message.as_deref().unwrap_or("FCM registration failed"));
        Ok(())
    })?);
    Ok(())
}

/// A class of the app's own dex: a thread Rust started finds only the system's classes through
/// `FindClass`, so it loads through the application's class loader.
fn app_class<'a>(env: &mut JNIEnv<'a>, context: &JObject<'_>, name: &str) -> JniResult<JClass<'a>> {
    let loader = env
        .call_method(context, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])?
        .l()?;
    let name = env.new_string(name)?;
    let class = env
        .call_method(
            &loader,
            "loadClass",
            "(Ljava/lang/String;)Ljava/lang/Class;",
            &[JValue::Object(&name)],
        )?
        .l()?;
    Ok(JClass::from(class))
}

fn string_extra(env: &mut JNIEnv<'_>, intent: &JObject<'_>, key: &str) -> JniResult<Option<String>> {
    let key = env.new_string(key)?;
    let value = env
        .call_method(
            intent,
            "getStringExtra",
            "(Ljava/lang/String;)Ljava/lang/String;",
            &[JValue::Object(&key)],
        )?
        .l()?;
    if value.is_null() {
        return Ok(None);
    }
    let value = JString::from(value);
    Ok(Some(String::from(env.get_string(&value)?)))
}
