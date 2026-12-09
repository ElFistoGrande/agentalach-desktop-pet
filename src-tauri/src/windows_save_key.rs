//! User-scoped, non-exportable ECDSA keys stored by Windows CNG.
use p256::ecdsa::Signature;
use sha2::{Digest, Sha256};
use std::{ffi::c_void, path::Path, ptr};

const TPM: &str = "Microsoft Platform Crypto Provider";
const SOFTWARE: &str = "Microsoft Software Key Storage Provider";
const SILENT: u32 = 0x40;
const MISSING: u32 = 0x80090016; // NTE_BAD_KEYSET
const EXISTS: u32 = 0x8009000f; // NTE_EXISTS

#[link(name = "ncrypt")]
extern "system" {
    fn NCryptOpenStorageProvider(out: *mut usize, name: *const u16, flags: u32) -> i32;
    fn NCryptOpenKey(provider: usize, out: *mut usize, name: *const u16, spec: u32, flags: u32) -> i32;
    fn NCryptCreatePersistedKey(provider: usize, out: *mut usize, alg: *const u16, name: *const u16, spec: u32, flags: u32) -> i32;
    fn NCryptFinalizeKey(key: usize, flags: u32) -> i32;
    fn NCryptExportKey(key: usize, wrap: usize, kind: *const u16, params: *const c_void, out: *mut u8, size: u32, written: *mut u32, flags: u32) -> i32;
    fn NCryptSignHash(key: usize, padding: *const c_void, hash: *const u8, len: u32, out: *mut u8, size: u32, written: *mut u32, flags: u32) -> i32;
    fn NCryptFreeObject(handle: usize) -> i32;
}

struct Handle(usize);
impl Drop for Handle {
    fn drop(&mut self) {
        if self.0 != 0 { unsafe { NCryptFreeObject(self.0); } }
    }
}

fn wide(s: &str) -> Vec<u16> { s.encode_utf16().chain(Some(0)).collect() }

fn checked(code: i32, operation: &str) -> Result<(), String> {
    if code == 0 { Ok(()) } else { Err(format!("{operation}: CNG status {:#010x}", code as u32)) }
}

pub struct Key {
    key: Handle,
    _provider: Handle,
    pub public: Vec<u8>,
}

impl Key {
    fn acquire(provider_name: &str, name: &str, create: bool) -> Result<Option<Self>, String> {
        let mut provider = Handle(0);
        let mut handle = Handle(0);
        let name = wide(name);
        unsafe {
            checked(NCryptOpenStorageProvider(&mut provider.0, wide(provider_name).as_ptr(), 0), provider_name)?;
            let open = NCryptOpenKey(provider.0, &mut handle.0, name.as_ptr(), 0, SILENT);
            if open as u32 == MISSING {
                if !create { return Ok(None); }
                // CNG defaults to a non-exportable private key. Never request overwrite or export permission.
                let new = NCryptCreatePersistedKey(provider.0, &mut handle.0, wide("ECDSA_P256").as_ptr(), name.as_ptr(), 0, 0);
                if new as u32 == EXISTS {
                    checked(NCryptOpenKey(provider.0, &mut handle.0, name.as_ptr(), 0, SILENT), "reopen key")?;
                } else {
                    checked(new, "create P-256 key")?;
                    checked(NCryptFinalizeKey(handle.0, SILENT), "finalize key")?;
                }
            } else {
                checked(open, "open key")?;
            }
            // BCRYPT_ECCPUBLIC_BLOB = little-endian magic and width, followed by big-endian X and Y.
            let mut blob = [0u8; 72];
            let mut written = 0;
            checked(NCryptExportKey(handle.0, 0, wide("ECCPUBLICBLOB").as_ptr(), ptr::null(), blob.as_mut_ptr(), 72, &mut written, 0), "export public key")?;
            if written != 72 || &blob[..4] != b"ECS1" || blob[4..8] != 32u32.to_le_bytes() {
                return Err("Unexpected Windows P-256 public key encoding".into());
            }
            let public = [&[4u8][..], &blob[8..]].concat();
            let key = Self { key: handle, _provider: provider, public };
            let probe = b"Agentalach save key self-test";
            if !super::verify(&key.public, probe, &key.sign(probe)?) {
                return Err("Windows signing key failed its self-test".into());
            }
            Ok(Some(key))
        }
    }

    pub fn sign(&self, message: &[u8]) -> Result<Vec<u8>, String> {
        let digest = Sha256::digest(message);
        let mut raw = [0u8; 64];
        let mut written = 0;
        unsafe {
            checked(NCryptSignHash(self.key.0, ptr::null(), digest.as_ptr(), 32, raw.as_mut_ptr(), 64, &mut written, SILENT), "sign save")?;
        }
        if written != 64 { return Err("Unexpected Windows signature length".into()); }
        let signature = Signature::from_slice(&raw).map_err(|e| e.to_string())?;
        Ok(signature.to_der().as_bytes().to_vec())
    }
}

pub fn open(path: &Path) -> Result<super::DeviceKey, String> {
    let name = match path.file_name().and_then(|n| n.to_str()) {
        Some("save-key-dev.json") => "Agentalach.Save.v2.Dev",
        Some("save-key.json") => "Agentalach.Save.v2",
        _ => return Err("Unknown Windows save key slot".into()),
    };
    if path.try_exists().map_err(|e| e.to_string())? {
        let (marker, sealed) = super::read_key_file(path).ok_or("Unreadable Windows save key metadata")?;
        let provider = match marker.as_slice() {
            b"tpm" => TPM, b"software" => SOFTWARE, _ => return Err("Unknown Windows save key provider".into()),
        };
        // A temporarily inaccessible provider must never silently replace an existing signing identity.
        let key = Key::acquire(provider, name, true)?.ok_or("Missing Windows key")?;
        return Ok(super::DeviceKey { key, sealed });
    }
    // Recover a previously provisioned key before creating one (e.g. after restoring a backup).
    for create in [false, true] {
        for (provider, marker) in [(TPM, "tpm"), (SOFTWARE, "software")] {
            match Key::acquire(provider, name, create) {
                Ok(Some(key)) => {
                    super::write_key_file(path, marker.as_bytes(), false)?;
                    return Ok(super::DeviceKey { key, sealed: false });
                }
                Ok(None) => (),
                Err(e) if provider == TPM => eprintln!("[save] TPM unavailable: {e}"),
                Err(e) => return Err(e),
            }
        }
    }
    Err("Unable to provision a Windows save key".into())
}
