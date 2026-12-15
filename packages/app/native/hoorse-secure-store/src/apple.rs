//! The Keychain: one generic password item per service and account.
//!
//! Items are readable after the device's first unlock, so background reconnects work while it is
//! locked, and they never leave this device: no iCloud Keychain, no backup restored elsewhere
//! (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`). An item an older build saved with the
//! default (when unlocked) takes this on its next save. macOS's file-based login keychain, the one
//! a Mac build without a keychain entitlement uses, accepts the attribute and ignores it.

use std::ptr;

use core_foundation::base::{CFType, TCFType};
use core_foundation::data::CFData;
use core_foundation::dictionary::CFDictionary;
use core_foundation::string::{CFString, CFStringRef};
use security_framework::base::Error;
use security_framework::passwords::{delete_generic_password, get_generic_password};
use security_framework_sys::access_control::kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly;
use security_framework_sys::base::{errSecDuplicateItem, errSecSuccess};
use security_framework_sys::item::{kSecAttrAccount, kSecAttrService, kSecClass, kSecClassGenericPassword, kSecValueData};
use security_framework_sys::keychain_item::{SecItemAdd, SecItemUpdate};

#[link(name = "Security", kind = "framework")]
unsafe extern "C" {
    // The attribute's key; security-framework-sys declares only its values.
    static kSecAttrAccessible: CFStringRef;
}

pub const NAME: &str = "keychain";
/// errSecItemNotFound.
const NOT_FOUND: i32 = -25300;

fn describe(error: Error) -> String {
    format!("Keychain error {}: {}", error.code(), error.message().unwrap_or_default())
}

/// A `kSec*` constant as a dictionary key or value.
fn constant(value: CFStringRef) -> CFString {
    unsafe { CFString::wrap_under_get_rule(value) }
}

pub fn get(service: &str, account: &str) -> Result<Option<String>, String> {
    match get_generic_password(service, account) {
        Ok(bytes) => String::from_utf8(bytes)
            .map(Some)
            .map_err(|_| "the Keychain item isn't UTF-8".into()),
        Err(error) if error.code() == NOT_FOUND => Ok(None),
        Err(error) => Err(describe(error)),
    }
}

pub fn set(service: &str, account: &str, value: &str) -> Result<(), String> {
    let item: [(CFString, CFType); 3] = unsafe {
        [
            (constant(kSecClass), constant(kSecClassGenericPassword).into_CFType()),
            (constant(kSecAttrService), CFString::new(service).into_CFType()),
            (constant(kSecAttrAccount), CFString::new(account).into_CFType()),
        ]
    };
    let attributes: [(CFString, CFType); 2] = unsafe {
        [
            (constant(kSecValueData), CFData::from_buffer(value.as_bytes()).into_CFType()),
            (
                constant(kSecAttrAccessible),
                constant(kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly).into_CFType(),
            ),
        ]
    };
    let add: Vec<(CFString, CFType)> = item.iter().chain(attributes.iter()).cloned().collect();
    let add = CFDictionary::from_CFType_pairs(&add);
    let mut status = unsafe { SecItemAdd(add.as_concrete_TypeRef(), ptr::null_mut()) };
    if status == errSecDuplicateItem {
        // The accessibility is updated too, so an older item moves to it.
        let query = CFDictionary::from_CFType_pairs(&item);
        let update = CFDictionary::from_CFType_pairs(&attributes);
        status = unsafe { SecItemUpdate(query.as_concrete_TypeRef(), update.as_concrete_TypeRef()) };
    }
    if status == errSecSuccess { Ok(()) } else { Err(describe(Error::from_code(status))) }
}

pub fn delete(service: &str, account: &str) -> Result<(), String> {
    match delete_generic_password(service, account) {
        Ok(()) => Ok(()),
        Err(error) if error.code() == NOT_FOUND => Ok(()),
        Err(error) => Err(describe(error)),
    }
}