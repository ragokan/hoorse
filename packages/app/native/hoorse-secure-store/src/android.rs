//! Android: AES-256-GCM under a non-exportable key in `AndroidKeyStore` (created on first use), the
//! sealed value in `<filesDir>/hoorse-secure-store/<hex(service \0 account)>` as
//! `[1][12-byte IV][ciphertext and tag]`, with `service \0 account` as associated data so a file
//! can't be moved to another name. Only the system's classes are used, so any thread finds them.

use std::{fs, io::ErrorKind, path::PathBuf, sync::OnceLock};

use nsh::{
    jni::{
        JNIEnv,
        errors::Result as JniResult,
        objects::{JByteArray, JObject, JString, JValue},
    },
    with_env,
};

pub const NAME: &str = "android-keystore";
const ALIAS: &str = "hoorse-secure-store.v1";
const VERSION: u8 = 1;
const IV_BYTES: usize = 12;
const BUILDER: &str = "android/security/keystore/KeyGenParameterSpec$Builder";
const BUILDER_RETURN: &str = "Landroid/security/keystore/KeyGenParameterSpec$Builder;";

static DIR: OnceLock<PathBuf> = OnceLock::new();

fn context<'a>() -> JObject<'a> {
    // SAFETY: NSH sets the application context, a global reference it never deletes, before any
    // module code runs; a JObject made from it is never deleted here.
    unsafe { JObject::from_raw(ndk_context::android_context().context().cast()) }
}

fn dir() -> Result<PathBuf, String> {
    if let Some(dir) = DIR.get() {
        return Ok(dir.clone());
    }
    let found = with_env(|env| {
        let context = context();
        let files = env.call_method(&context, "getFilesDir", "()Ljava/io/File;", &[])?.l()?;
        let path = env.call_method(&files, "getAbsolutePath", "()Ljava/lang/String;", &[])?.l()?;
        let path: String = env.get_string(&JString::from(path))?.into();
        Ok(PathBuf::from(path).join("hoorse-secure-store"))
    })
    .map_err(|error| format!("the app's files folder couldn't be read: {error}"))?;
    Ok(DIR.get_or_init(|| found).clone())
}

fn name(service: &str, account: &str) -> Vec<u8> {
    let mut name = Vec::with_capacity(service.len() + 1 + account.len());
    name.extend_from_slice(service.as_bytes());
    name.push(0);
    name.extend_from_slice(account.as_bytes());
    name
}

fn file(service: &str, account: &str) -> Result<PathBuf, String> {
    let hex: String = name(service, account).iter().map(|byte| format!("{byte:02x}")).collect();
    Ok(dir()?.join(hex))
}

fn string_array<'l>(env: &mut JNIEnv<'l>, item: &str) -> JniResult<JObject<'l>> {
    let item = env.new_string(item)?;
    Ok(JObject::from(env.new_object_array(1, "java/lang/String", &item)?))
}

/// The Keystore key, made the first time.
fn secret_key<'l>(env: &mut JNIEnv<'l>) -> JniResult<JObject<'l>> {
    let provider = env.new_string("AndroidKeyStore")?;
    let store = env
        .call_static_method(
            "java/security/KeyStore",
            "getInstance",
            "(Ljava/lang/String;)Ljava/security/KeyStore;",
            &[JValue::Object(&provider)],
        )?
        .l()?;
    env.call_method(&store, "load", "(Ljava/security/KeyStore$LoadStoreParameter;)V", &[JValue::Object(&JObject::null())])?;
    let alias = env.new_string(ALIAS)?;
    let present = env.call_method(&store, "containsAlias", "(Ljava/lang/String;)Z", &[JValue::Object(&alias)])?.z()?;
    if !present {
        // PURPOSE_ENCRYPT | PURPOSE_DECRYPT.
        let builder = env.new_object(BUILDER, "(Ljava/lang/String;I)V", &[JValue::Object(&alias), JValue::Int(3)])?;
        let modes = string_array(env, "GCM")?;
        env.call_method(&builder, "setBlockModes", &format!("([Ljava/lang/String;){BUILDER_RETURN}"), &[JValue::Object(&modes)])?;
        let paddings = string_array(env, "NoPadding")?;
        env.call_method(&builder, "setEncryptionPaddings", &format!("([Ljava/lang/String;){BUILDER_RETURN}"), &[JValue::Object(&paddings)])?;
        env.call_method(&builder, "setKeySize", &format!("(I){BUILDER_RETURN}"), &[JValue::Int(256)])?;
        let spec = env.call_method(&builder, "build", "()Landroid/security/keystore/KeyGenParameterSpec;", &[])?.l()?;
        let aes = env.new_string("AES")?;
        let generator = env
            .call_static_method(
                "javax/crypto/KeyGenerator",
                "getInstance",
                "(Ljava/lang/String;Ljava/lang/String;)Ljavax/crypto/KeyGenerator;",
                &[JValue::Object(&aes), JValue::Object(&provider)],
            )?
            .l()?;
        env.call_method(&generator, "init", "(Ljava/security/spec/AlgorithmParameterSpec;)V", &[JValue::Object(&spec)])?;
        env.call_method(&generator, "generateKey", "()Ljavax/crypto/SecretKey;", &[])?;
    }
    env.call_method(
        &store,
        "getKey",
        "(Ljava/lang/String;[C)Ljava/security/Key;",
        &[JValue::Object(&alias), JValue::Object(&JObject::null())],
    )?
    .l()
}

/// An AES/GCM cipher in `mode` (1 encrypt, 2 decrypt) with `aad` given.
fn cipher<'l>(env: &mut JNIEnv<'l>, mode: i32, key: &JObject, iv: Option<&[u8]>, aad: &[u8]) -> JniResult<JObject<'l>> {
    let transformation = env.new_string("AES/GCM/NoPadding")?;
    let cipher = env
        .call_static_method("javax/crypto/Cipher", "getInstance", "(Ljava/lang/String;)Ljavax/crypto/Cipher;", &[JValue::Object(&transformation)])?
        .l()?;
    match iv {
        None => {
            env.call_method(&cipher, "init", "(ILjava/security/Key;)V", &[JValue::Int(mode), JValue::Object(key)])?;
        }
        Some(iv) => {
            let iv = env.byte_array_from_slice(iv)?;
            let spec = env.new_object("javax/crypto/spec/GCMParameterSpec", "(I[B)V", &[JValue::Int(128), JValue::Object(&iv)])?;
            env.call_method(
                &cipher,
                "init",
                "(ILjava/security/Key;Ljava/security/spec/AlgorithmParameterSpec;)V",
                &[JValue::Int(mode), JValue::Object(key), JValue::Object(&spec)],
            )?;
        }
    }
    let aad = env.byte_array_from_slice(aad)?;
    env.call_method(&cipher, "updateAAD", "([B)V", &[JValue::Object(&aad)])?;
    Ok(cipher)
}

fn bytes_of(env: &mut JNIEnv<'_>, value: JObject<'_>) -> JniResult<Vec<u8>> {
    env.convert_byte_array(JByteArray::from(value))
}

fn do_final(env: &mut JNIEnv<'_>, cipher: &JObject, input: &[u8]) -> JniResult<Vec<u8>> {
    let input = env.byte_array_from_slice(input)?;
    let output = env.call_method(cipher, "doFinal", "([B)[B", &[JValue::Object(&input)])?.l()?;
    bytes_of(env, output)
}

pub fn set(service: &str, account: &str, value: &str) -> Result<(), String> {
    let path = file(service, account)?;
    let aad = name(service, account);
    let sealed = with_env(|env| {
        let key = secret_key(env)?;
        let cipher = cipher(env, 1, &key, None, &aad)?;
        let iv = env.call_method(&cipher, "getIV", "()[B", &[])?.l()?;
        let iv = bytes_of(env, iv)?;
        let sealed = do_final(env, &cipher, value.as_bytes())?;
        let mut out = Vec::with_capacity(1 + iv.len() + sealed.len());
        out.push(VERSION);
        out.extend_from_slice(&iv);
        out.extend_from_slice(&sealed);
        Ok(out)
    })
    .map_err(|error| format!("the Android Keystore couldn't seal the value: {error}"))?;
    if sealed.len() < 1 + IV_BYTES + 16 || sealed[1..1 + IV_BYTES].len() != IV_BYTES {
        return Err("the Android Keystore gave an unexpected IV".into());
    }
    let folder = path.parent().ok_or("no folder")?;
    fs::create_dir_all(folder).map_err(|error| format!("the secure store's folder couldn't be made: {error}"))?;
    let temporary = path.with_extension("tmp");
    fs::write(&temporary, &sealed).map_err(|error| format!("the sealed value couldn't be written: {error}"))?;
    fs::rename(&temporary, &path).map_err(|error| format!("the sealed value couldn't be saved: {error}"))
}

pub fn get(service: &str, account: &str) -> Result<Option<String>, String> {
    let path = file(service, account)?;
    let sealed = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("the sealed value couldn't be read: {error}")),
    };
    let aad = name(service, account);
    let opened = if sealed.len() >= 1 + IV_BYTES + 16 && sealed[0] == VERSION {
        with_env(|env| {
            let key = secret_key(env)?;
            let cipher = cipher(env, 2, &key, Some(&sealed[1..1 + IV_BYTES]), &aad)?;
            do_final(env, &cipher, &sealed[1 + IV_BYTES..])
        })
        .ok()
    } else {
        None
    };
    match opened.map(String::from_utf8) {
        Some(Ok(value)) => Ok(Some(value)),
        // The key that sealed it is gone (a restore, cleared credentials) or the file is damaged:
        // the value can't come back, so it reads as never kept and the host pairs again.
        _ => {
            let _ = fs::remove_file(&path);
            Ok(None)
        }
    }
}

pub fn delete(service: &str, account: &str) -> Result<(), String> {
    match fs::remove_file(file(service, account)?) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("the sealed value couldn't be removed: {error}")),
    }
}