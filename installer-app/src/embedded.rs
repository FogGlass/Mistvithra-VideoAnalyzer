//! Compile-time embedded, signed installation payload.
//! Built by scripts/build-installer.mjs via installer-app/build.rs.
//! Private signing key never enters the binary — only payload ZIP, its minisign signature, SHA256 and public key.

pub static EMBEDDED_ZIP: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/embedded-payload.zip"));
pub static EMBEDDED_SHA256_STR: &str = include_str!(concat!(env!("OUT_DIR"), "/embedded-payload.sha256"));
pub static EMBEDDED_MINISIG_STR: &str = include_str!(concat!(env!("OUT_DIR"), "/embedded-payload.minisig"));
pub static EMBEDDED_PUBKEY_STR: &str = include_str!(concat!(env!("OUT_DIR"), "/embedded-payload.pubkey"));
pub static EMBEDDED_VERSION_STR: &str = include_str!(concat!(env!("OUT_DIR"), "/embedded-version.txt"));
pub static EMBEDDED_UNCOMPRESSED_STR: &str = include_str!(concat!(env!("OUT_DIR"), "/embedded-uncompressed.txt"));

pub fn available() -> bool {
    cfg!(va_embedded_payload) && !EMBEDDED_ZIP.is_empty() && !EMBEDDED_MINISIG_STR.trim().is_empty()
}

pub fn version() -> Option<String> {
    if available() { Some(EMBEDDED_VERSION_STR.trim().to_string()) } else { None }
}

pub fn sha256() -> Option<String> {
    if available() { Some(EMBEDDED_SHA256_STR.trim().to_ascii_lowercase()) } else { None }
}

pub fn uncompressed_bytes() -> u64 {
    if !available() { return 0; }
    EMBEDDED_UNCOMPRESSED_STR.trim().parse::<u64>().unwrap_or(0)
}
