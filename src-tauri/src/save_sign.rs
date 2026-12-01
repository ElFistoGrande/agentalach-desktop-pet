//! Signed saves. The save file is
//! `{"save": "<game json>", "alg": "p256", "key": "enclave"|"software", "pub": "<hex>", "sig": "<hex>"}`:
//! an ECDSA P-256 signature (DER) over the game JSON, made with a key that belongs to this device.
//!
//! Two kinds of key, and the file says which one signed it:
//! * `enclave`: generated inside the Mac's Secure Enclave (Apple silicon, T2 Intel). The private key
//!   never leaves the chip; what we keep on disk is the enclave's wrapped handle to it, useless on any
//!   other Mac.
//! * `software`: a plain P-256 key in the key file, for Macs without an enclave (older Intel, VMs)
//!   and other platforms. Anyone who can read that file can sign, so this only stops casual edits.
//!
//! The trusted public key is never read from disk: it is derived from the device key each launch, and
//! the `pub` in the save file only serves to tell "signed by another device" apart from "edited".
//! See "Signed saves" in the README for what this does and does not protect against.

use p256::ecdsa::{
    signature::{Signer as _, Verifier as _},
    Signature, SigningKey, VerifyingKey,
};
use std::{fs, path::Path};

/// Signed bytes = this prefix + the game JSON, so the key can't be tricked into signing anything else.
const DOMAIN: &[u8] = b"desktop-pet save v2\n";

pub enum Signer {
    #[cfg(target_os = "macos")]
    Enclave(enclave::Key),
    Software(SigningKey),
}

impl Signer {
    /// "enclave" or "software": which path this device is on.
    pub fn kind(&self) -> &'static str {
        match self {
            #[cfg(target_os = "macos")]
            Signer::Enclave(_) => "enclave",
            Signer::Software(_) => "software",
        }
    }

    /// Public key, SEC1 uncompressed (65 bytes).
    pub fn public(&self) -> Vec<u8> {
        match self {
            #[cfg(target_os = "macos")]
            Signer::Enclave(k) => k.public.clone(),
            Signer::Software(k) => k.verifying_key().to_encoded_point(false).as_bytes().to_vec(),
        }
    }

    /// DER ECDSA signature over SHA-256 of `msg`.
    fn sign(&self, msg: &[u8]) -> Result<Vec<u8>, String> {
        match self {
            #[cfg(target_os = "macos")]
            Signer::Enclave(k) => k.sign(msg),
            Signer::Software(k) => {
                let sig: Signature = k.sign(msg);
                Ok(sig.to_der().as_bytes().to_vec())
            }
        }
    }
}

fn verify(public: &[u8], msg: &[u8], sig_der: &[u8]) -> bool {
    let (Ok(key), Ok(sig)) = (VerifyingKey::from_sec1_bytes(public), Signature::from_der(sig_der)) else {
        return false;
    };
    key.verify(msg, &sig).is_ok()
}

fn message(json: &str) -> Vec<u8> {
    [DOMAIN, json.as_bytes()].concat()
}

// ---- the device key file: {"kind": "enclave"|"software", "key": "<hex>", "sealed": bool} ----------
// `key` is the enclave's wrapped handle, or the software private key. `sealed` flips to true once
// this install has written a save with the device key; from then on saves in the old HMAC format
// are no longer taken over (see `check_save`).

pub struct DeviceKey {
    pub signer: Signer,
    pub sealed: bool,
}

fn read_key_file(path: &Path) -> Option<(String, Vec<u8>, bool)> {
    let v: serde_json::Value = serde_json::from_str(&fs::read_to_string(path).ok()?).ok()?;
    let key = hex::decode(v.get("key")?.as_str()?).ok()?;
    Some((v.get("kind")?.as_str()?.to_string(), key, v.get("sealed").and_then(|s| s.as_bool()).unwrap_or(false)))
}

fn write_key_file(path: &Path, kind: &str, key: &[u8], sealed: bool) -> Result<(), String> {
    let text = serde_json::json!({ "kind": kind, "key": hex::encode(key), "sealed": sealed }).to_string();
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, text).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(tmp, path).map_err(|e| e.to_string())
}

/// Load this device's signing key from `path`, creating it on first use.
///
/// Order: the stored enclave key if this Mac's enclave still accepts it → a new enclave key → the
/// stored software key → a new software key. So a Mac with an enclave never signs with a software
/// key, even if someone drops one into the key file; and a key file that came from another Mac
/// (Migration Assistant, a restored backup) is replaced by a fresh key for this one.
/// `allow_enclave: false` forces the software path (tests).
pub fn open(path: &Path, allow_enclave: bool) -> Result<DeviceKey, String> {
    let stored = read_key_file(path);
    // A replaced key keeps the old file's `sealed`: a save that moved here from another Mac was
    // signed by that Mac's key, so the HMAC takeover has nothing left to do.
    let sealed = stored.as_ref().is_some_and(|s| s.2);

    #[cfg(target_os = "macos")]
    if allow_enclave {
        if let Some((kind, blob, _)) = &stored {
            if kind == "enclave" {
                match enclave::Key::restore(blob) {
                    Ok(key) => return Ok(DeviceKey { signer: Signer::Enclave(key), sealed }),
                    Err(e) => eprintln!("[save] stored enclave key not usable on this Mac ({e}); making a new one"),
                }
            }
        }
        match enclave::Key::create() {
            Ok((key, blob)) => {
                write_key_file(path, "enclave", &blob, sealed)?;
                return Ok(DeviceKey { signer: Signer::Enclave(key), sealed });
            }
            Err(e) => eprintln!("[save] no Secure Enclave key ({e}); falling back to a software key"),
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = allow_enclave;

    if let Some((kind, secret, _)) = &stored {
        if kind == "software" {
            if let Ok(key) = SigningKey::from_slice(secret) {
                return Ok(DeviceKey { signer: Signer::Software(key), sealed });
            }
        }
    }
    let key = SigningKey::random(&mut rand_core::OsRng);
    write_key_file(path, "software", &key.to_bytes(), sealed)?;
    Ok(DeviceKey { signer: Signer::Software(key), sealed })
}

/// Record that this install has signed a save with its device key.
pub fn seal(path: &Path) -> Result<(), String> {
    let (kind, key, _) = read_key_file(path).ok_or("device key file is missing")?;
    write_key_file(path, &kind, &key, true)
}

// ---- the save file ---------------------------------------------------------------------------

/// What `load_save` found: `{status, json, signer}`. status:
/// * "none": no save.
/// * "ok": signed by this device's key.
/// * "moved": correctly signed, but by a key that isn't this device's (the save came from another
///   Mac, or this Mac's key was lost). Not provably edited, not vouched for either.
/// * "hmac": the pre-device-key format (`{"save", "sig"}` with an HMAC we can no longer check),
///   on an install that hasn't written a device-signed save yet: taken over once.
/// * "unsigned": plain JSON from before any signing existed.
/// * "tampered": anything else (bad signature, unreadable, old format on a sealed install).
///
/// `json` is the game state whenever it could be read, even if tampered, so the game can keep
/// harmless parts (pet position…). `signer` is this device's key kind.
pub fn loaded(status: &str, json: Option<String>, signer: &str) -> serde_json::Value {
    serde_json::json!({ "status": status, "json": json, "signer": signer })
}

/// Sign game JSON into the save-file text.
pub fn sign_save(json: &str, signer: &Signer) -> Result<String, String> {
    let sig = signer.sign(&message(json))?;
    Ok(serde_json::json!({
        "save": json,
        "alg": "p256",
        "key": signer.kind(),
        "pub": hex::encode(signer.public()),
        "sig": hex::encode(sig),
    })
    .to_string())
}

/// Check save-file text against this device's key: `{status, json, signer}` as described on `loaded`.
pub fn check_save(text: &str, key: &DeviceKey) -> serde_json::Value {
    let kind = key.signer.kind();
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return loaded("tampered", None, kind);
    };
    let field = |name: &str| value.get(name).and_then(|v| v.as_str());
    match (field("save"), field("sig")) {
        (Some(save), Some(sig)) => {
            let status = match value.get("alg") {
                Some(alg) if alg == "p256" => {
                    let public = field("pub").and_then(|p| hex::decode(p).ok()).unwrap_or_default();
                    let sig = hex::decode(sig).unwrap_or_default();
                    if !verify(&public, &message(save), &sig) {
                        "tampered"
                    } else if public == key.signer.public() {
                        "ok"
                    } else {
                        "moved"
                    }
                }
                // No "alg": the HMAC-SHA256 format (64 hex chars). Its key is gone from the app, so
                // the MAC can't be checked; the frontend takes such a save over once (old save
                // versions only), and never again once this install has sealed its device key.
                None if !key.sealed && sig.len() == 64 && hex::decode(sig).is_ok() => "hmac",
                _ => "tampered",
            };
            loaded(status, Some(save.to_string()), kind)
        }
        _ if value.get("saveVersion").is_some() => loaded("unsigned", Some(text.to_string()), kind),
        _ => loaded("tampered", None, kind),
    }
}

// ---- Secure Enclave ----------------------------------------------------------------------------
// The key is created non-permanent (it is not a keychain item) and we store the enclave's wrapped
// handle ourselves, the way CryptoKit's `SecureEnclave.P256.Signing.PrivateKey.dataRepresentation`
// works. A keychain-bound key (data protection keychain + access group) would also stop other
// processes from using it, but needs a real Apple team signature: ad-hoc signed, it fails with
// errSecMissingEntitlement (-34018).
#[cfg(target_os = "macos")]
pub mod enclave {
    use core_foundation::{
        base::{CFType, CFTypeRef, TCFType},
        boolean::CFBoolean,
        data::{CFData, CFDataRef},
        dictionary::{CFDictionary, CFDictionaryRef},
        error::{CFError, CFErrorRef},
        number::CFNumber,
        string::{CFString, CFStringRef},
    };
    use std::ptr;

    const ACCESS_CONTROL_PRIVATE_KEY_USAGE: usize = 1 << 30; // kSecAccessControlPrivateKeyUsage

    #[link(name = "Security", kind = "framework")]
    extern "C" {
        static kSecAttrKeyType: CFStringRef;
        static kSecAttrKeyTypeECSECPrimeRandom: CFStringRef;
        static kSecAttrKeySizeInBits: CFStringRef;
        static kSecAttrKeyClass: CFStringRef;
        static kSecAttrKeyClassPrivate: CFStringRef;
        static kSecAttrTokenID: CFStringRef;
        static kSecAttrTokenIDSecureEnclave: CFStringRef;
        static kSecPrivateKeyAttrs: CFStringRef;
        static kSecAttrIsPermanent: CFStringRef;
        static kSecAttrAccessControl: CFStringRef;
        static kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly: CFStringRef;
        static kSecKeyAlgorithmECDSASignatureMessageX962SHA256: CFStringRef;

        fn SecAccessControlCreateWithFlags(allocator: CFTypeRef, protection: CFTypeRef, flags: usize, error: *mut CFErrorRef) -> CFTypeRef;
        fn SecKeyCreateRandomKey(parameters: CFDictionaryRef, error: *mut CFErrorRef) -> CFTypeRef;
        fn SecKeyCreateWithData(data: CFDataRef, attributes: CFDictionaryRef, error: *mut CFErrorRef) -> CFTypeRef;
        fn SecKeyCopyAttributes(key: CFTypeRef) -> CFDictionaryRef;
        fn SecKeyCopyPublicKey(key: CFTypeRef) -> CFTypeRef;
        fn SecKeyCopyExternalRepresentation(key: CFTypeRef, error: *mut CFErrorRef) -> CFDataRef;
        fn SecKeyCreateSignature(key: CFTypeRef, algorithm: CFStringRef, data: CFDataRef, error: *mut CFErrorRef) -> CFDataRef;
    }

    /// The attribute holding the enclave's wrapped key handle (kSecAttrTokenOID; not exported by name).
    const TOKEN_OID: &str = "toid";

    /// A private key living in the Secure Enclave. `key` is only a reference to it.
    pub struct Key {
        key: CFType,
        pub public: Vec<u8>,
    }
    // SecKeyRef is immutable and documented thread-safe.
    unsafe impl Send for Key {}
    unsafe impl Sync for Key {}

    unsafe fn s(r: CFStringRef) -> CFString {
        CFString::wrap_under_get_rule(r)
    }

    /// Turn a (possibly null) result + error out-param into a Result.
    unsafe fn taken(result: CFTypeRef, error: CFErrorRef) -> Result<CFType, String> {
        if !result.is_null() {
            return Ok(CFType::wrap_under_create_rule(result));
        }
        if error.is_null() {
            return Err("unknown error".into());
        }
        let e = CFError::wrap_under_create_rule(error);
        Err(format!("{} ({})", e.description(), e.code()))
    }

    impl Key {
        /// Generate a new key inside the enclave: (key, wrapped handle to store).
        pub fn create() -> Result<(Key, Vec<u8>), String> {
            unsafe {
                let mut error: CFErrorRef = ptr::null_mut();
                let access = taken(
                    SecAccessControlCreateWithFlags(
                        ptr::null(),
                        kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as CFTypeRef,
                        ACCESS_CONTROL_PRIVATE_KEY_USAGE,
                        &mut error,
                    ),
                    error,
                )?;
                let private = CFDictionary::from_CFType_pairs(&[
                    (s(kSecAttrIsPermanent), CFBoolean::false_value().as_CFType()),
                    (s(kSecAttrAccessControl), access),
                ]);
                let params = CFDictionary::from_CFType_pairs(&[
                    (s(kSecAttrKeyType), s(kSecAttrKeyTypeECSECPrimeRandom).as_CFType()),
                    (s(kSecAttrKeySizeInBits), CFNumber::from(256i32).as_CFType()),
                    (s(kSecAttrTokenID), s(kSecAttrTokenIDSecureEnclave).as_CFType()),
                    (s(kSecPrivateKeyAttrs), private.as_CFType()),
                ]);
                let mut error: CFErrorRef = ptr::null_mut();
                let key = taken(SecKeyCreateRandomKey(params.as_concrete_TypeRef(), &mut error), error)?;

                let attrs_ref = SecKeyCopyAttributes(key.as_CFTypeRef());
                if attrs_ref.is_null() {
                    return Err("enclave key has no attributes".into());
                }
                let attrs: CFDictionary<CFString, CFType> = CFDictionary::wrap_under_create_rule(attrs_ref);
                let blob = attrs
                    .find(CFString::new(TOKEN_OID))
                    .and_then(|v| v.downcast::<CFData>())
                    .map(|d| d.bytes().to_vec())
                    .ok_or("enclave key has no wrapped handle")?;
                Ok((Key::checked(key)?, blob))
            }
        }

        /// Bring back a key from its wrapped handle. Fails if this Mac's enclave didn't make it.
        pub fn restore(blob: &[u8]) -> Result<Key, String> {
            unsafe {
                let attrs = CFDictionary::from_CFType_pairs(&[
                    (s(kSecAttrKeyType), s(kSecAttrKeyTypeECSECPrimeRandom).as_CFType()),
                    (s(kSecAttrKeyClass), s(kSecAttrKeyClassPrivate).as_CFType()),
                    (s(kSecAttrTokenID), s(kSecAttrTokenIDSecureEnclave).as_CFType()),
                    (CFString::new(TOKEN_OID), CFData::from_buffer(blob).as_CFType()),
                ]);
                let mut error: CFErrorRef = ptr::null_mut();
                let empty = CFData::from_buffer(&[]);
                let key = taken(SecKeyCreateWithData(empty.as_concrete_TypeRef(), attrs.as_concrete_TypeRef(), &mut error), error)?;
                Key::checked(key)
            }
        }

        /// Read the public key, then prove the enclave really holds the private half by signing
        /// with it. A handle from another Mac (or a made-up one) still "restores" and even reports
        /// a public key; it only fails once asked to sign.
        unsafe fn checked(key: CFType) -> Result<Key, String> {
            let public_key = SecKeyCopyPublicKey(key.as_CFTypeRef());
            if public_key.is_null() {
                return Err("enclave key has no public key".into());
            }
            let public_key = CFType::wrap_under_create_rule(public_key);
            let mut error: CFErrorRef = ptr::null_mut();
            let data = taken(SecKeyCopyExternalRepresentation(public_key.as_CFTypeRef(), &mut error) as CFTypeRef, error)?;
            let public = data.downcast::<CFData>().ok_or("public key is not data")?.bytes().to_vec();
            let key = Key { key, public };
            let probe = b"desktop-pet key self-test";
            if !super::verify(&key.public, probe, &key.sign(probe)?) {
                return Err("enclave signature does not match its public key".into());
            }
            Ok(key)
        }

        /// DER ECDSA signature over SHA-256 of `msg`, computed by the enclave.
        pub fn sign(&self, msg: &[u8]) -> Result<Vec<u8>, String> {
            unsafe {
                let mut error: CFErrorRef = ptr::null_mut();
                let data = CFData::from_buffer(msg);
                let sig = SecKeyCreateSignature(
                    self.key.as_CFTypeRef(),
                    kSecKeyAlgorithmECDSASignatureMessageX962SHA256,
                    data.as_concrete_TypeRef(),
                    &mut error,
                );
                let sig = taken(sig as CFTypeRef, error)?;
                Ok(sig.downcast::<CFData>().ok_or("signature is not data")?.bytes().to_vec())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    const JSON: &str = r#"{"saveVersion":10,"currency":12}"#;

    /// A fresh key-file path in its own temp dir.
    fn key_path(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pet-save-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir.join("save-key.json")
    }

    fn software(name: &str) -> (PathBuf, DeviceKey) {
        let path = key_path(name);
        let key = open(&path, false).unwrap();
        (path, key)
    }

    /// The real Secure Enclave, or None (with a note) where there isn't one: VMs, older Intel Macs.
    #[cfg(target_os = "macos")]
    fn hardware(name: &str) -> Option<(PathBuf, DeviceKey)> {
        let path = key_path(name);
        let key = open(&path, true).unwrap();
        if key.signer.kind() != "enclave" {
            eprintln!("SKIPPED {name}: no Secure Enclave on this machine");
            return None;
        }
        Some((path, key))
    }

    #[test]
    fn signed_save_round_trips() {
        let (_, key) = software("round-trip");
        let file = sign_save(JSON, &key.signer).unwrap();
        let r = check_save(&file, &key);
        assert_eq!(r["status"], "ok");
        assert_eq!(r["json"], JSON);
        assert_eq!(r["signer"], "software");
        assert!(file.contains(r#""key":"software""#), "the file says which kind of key signed it");
    }

    #[test]
    fn edited_save_is_caught() {
        let (_, key) = software("edited");
        let file = sign_save(JSON, &key.signer).unwrap().replace("12", "999999");
        let r = check_save(&file, &key);
        assert_eq!(r["status"], "tampered");
        assert!(r["json"].as_str().unwrap().contains("999999")); // still readable, to keep harmless parts
    }

    #[test]
    fn signature_or_key_swaps_are_caught() {
        let (_, key) = software("swaps");
        let mut v: serde_json::Value = serde_json::from_str(&sign_save(JSON, &key.signer).unwrap()).unwrap();
        let good = v.clone();
        v["sig"] = "00".into();
        assert_eq!(check_save(&v.to_string(), &key)["status"], "tampered");
        v = good.clone();
        v["pub"] = "04".into();
        assert_eq!(check_save(&v.to_string(), &key)["status"], "tampered");
        v = good.clone();
        v["alg"] = "none".into();
        assert_eq!(check_save(&v.to_string(), &key)["status"], "tampered");
        // Dropping "alg" to pass a new save off as an old HMAC one: the signature isn't 64 hex chars.
        v = good;
        v.as_object_mut().unwrap().remove("alg");
        assert_eq!(check_save(&v.to_string(), &key)["status"], "tampered");
    }

    #[test]
    fn save_from_another_device_is_moved_not_tampered() {
        let (_, here) = software("moved-here");
        let (_, there) = software("moved-there");
        let file = sign_save(JSON, &there.signer).unwrap();
        assert_eq!(check_save(&file, &here)["status"], "moved");
        assert_eq!(check_save(&file, &here)["json"], JSON);
        // …but an edited one is still tampered, whoever signed it.
        assert_eq!(check_save(&file.replace("12", "999999"), &here)["status"], "tampered");
    }

    #[test]
    fn old_hmac_save_migrates_once() {
        // What v0.3.16 wrote: {"save", "sig": hex HMAC-SHA256}.
        let old = serde_json::json!({ "save": r#"{"saveVersion":9,"currency":340}"#, "sig": "5f".repeat(32) }).to_string();
        let (path, key) = software("hmac");
        assert!(!key.sealed);
        let r = check_save(&old, &key);
        assert_eq!(r["status"], "hmac");
        assert_eq!(r["json"], r#"{"saveVersion":9,"currency":340}"#);

        // Once the install has written a device-signed save, the old format is refused.
        seal(&path).unwrap();
        let key = open(&path, false).unwrap();
        assert!(key.sealed);
        assert_eq!(check_save(&old, &key)["status"], "tampered");
    }

    #[test]
    fn plain_and_garbage_files() {
        let (_, key) = software("plain");
        assert_eq!(check_save(r#"{"saveVersion":4,"currency":3}"#, &key)["status"], "unsigned"); // legacy v1–v4
        assert_eq!(check_save("not json", &key)["status"], "tampered");
        assert_eq!(check_save(r#"{"save":"{}","sig":"zz"}"#, &key)["status"], "tampered");
        assert_eq!(check_save(r#"{"save":"{}"}"#, &key)["status"], "tampered");
    }

    #[test]
    fn software_fallback_persists_its_key() {
        let (path, first) = software("fallback");
        assert_eq!(first.signer.kind(), "software");
        let file = sign_save(JSON, &first.signer).unwrap();
        let again = open(&path, false).unwrap();
        assert_eq!(again.signer.public(), first.signer.public(), "same key after a restart");
        assert_eq!(check_save(&file, &again)["status"], "ok");

        // A wrecked key file gets a new key; the old save then reads as moved.
        fs::write(&path, "garbage").unwrap();
        let fresh = open(&path, false).unwrap();
        assert_ne!(fresh.signer.public(), first.signer.public());
        assert_eq!(check_save(&file, &fresh)["status"], "moved");
    }

    #[test]
    fn replaced_key_stays_sealed() {
        let (path, _) = software("sealed");
        seal(&path).unwrap();
        // A software key file where an enclave key is wanted (or the reverse) is replaced, keeping `sealed`.
        let text = fs::read_to_string(&path).unwrap().replace("software", "enclave");
        fs::write(&path, text).unwrap();
        let key = open(&path, false).unwrap();
        assert_eq!(key.signer.kind(), "software");
        assert!(key.sealed);
    }

    // ---- real hardware: these talk to this Mac's Secure Enclave, nothing is mocked ----------------

    #[cfg(target_os = "macos")]
    #[test]
    fn enclave_round_trip_and_tamper() {
        let Some((path, key)) = hardware("enclave-round-trip") else { return };
        let file = sign_save(JSON, &key.signer).unwrap();
        assert!(file.contains(r#""key":"enclave""#));
        assert_eq!(check_save(&file, &key)["status"], "ok");
        assert_eq!(check_save(&file.replace("12", "999999"), &key)["status"], "tampered");

        // After a restart the stored handle gives the same enclave key back.
        let again = open(&path, true).unwrap();
        assert_eq!(again.signer.kind(), "enclave");
        assert_eq!(again.signer.public(), key.signer.public());
        assert_eq!(check_save(&file, &again)["status"], "ok");

        // The key file holds only the enclave's wrapped handle, never the private scalar: a handle
        // is hundreds of bytes, and using it as a software key must not reproduce the public key.
        let (_, blob, _) = read_key_file(&path).unwrap();
        assert!(blob.len() > 64);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn enclave_handle_from_elsewhere_is_replaced() {
        let Some((path, key)) = hardware("enclave-foreign") else { return };
        let file = sign_save(JSON, &key.signer).unwrap();
        // Corrupt the handle: what a key file copied from another Mac looks like to this enclave.
        let (_, mut blob, _) = read_key_file(&path).unwrap();
        let mid = blob.len() / 2;
        blob[mid] ^= 0xff;
        write_key_file(&path, "enclave", &blob, true).unwrap();

        let fresh = open(&path, true).unwrap();
        assert_eq!(fresh.signer.kind(), "enclave");
        assert_ne!(fresh.signer.public(), key.signer.public());
        assert!(fresh.sealed);
        assert_eq!(check_save(&file, &fresh)["status"], "moved");
        assert_eq!(check_save(&sign_save(JSON, &fresh.signer).unwrap(), &fresh)["status"], "ok");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn enclave_mac_ignores_a_software_key_file() {
        let Some((path, _)) = hardware("enclave-downgrade") else { return };
        // Someone swaps in a software key they control and signs a save with it.
        let theirs = SigningKey::random(&mut rand_core::OsRng);
        write_key_file(&path, "software", &theirs.to_bytes(), true).unwrap();
        let forged = sign_save(JSON, &Signer::Software(theirs)).unwrap();

        let key = open(&path, true).unwrap();
        assert_eq!(key.signer.kind(), "enclave");
        assert_eq!(check_save(&forged, &key)["status"], "moved", "never ok");
    }
}
