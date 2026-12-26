use sha2::{Digest, Sha256};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::error::{CoreError, CoreResult};

static STAMP_COUNTER: AtomicU64 = AtomicU64::new(1);

pub fn now_unix_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

pub fn unique_stamp() -> String {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let seq = STAMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{}-{}-{}", std::process::id(), nanos, seq)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

pub fn sha256_file_sync(path: &Path) -> CoreResult<String> {
    use std::io::Read;
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 { break; }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

const B64_ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn base64_encode(input: &[u8]) -> String {
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_ALPHABET[((n >> 18) & 63) as usize] as char);
        out.push(B64_ALPHABET[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { B64_ALPHABET[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { B64_ALPHABET[(n & 63) as usize] as char } else { '=' });
    }
    out
}

/// Atomic-ish file replace: write & fsync complete temp file in same directory, back up old target, rename.
pub fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> CoreResult<()> {
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let file_name = target.file_name().and_then(|s| s.to_str()).unwrap_or("data");
    let tmp = target.with_file_name(format!(".{}.tmp-{}", file_name, unique_stamp()));
    {
        use std::io::Write;
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    if target.exists() {
        let backup = target.with_file_name(format!(".{}.bak-{}", file_name, unique_stamp()));
        std::fs::rename(target, &backup)?;
        match std::fs::rename(&tmp, target) {
            Ok(()) => {
                let _ = std::fs::remove_file(backup);
            }
            Err(e) => {
                let _ = std::fs::rename(&backup, target);
                let _ = std::fs::remove_file(&tmp);
                return Err(e.into());
            }
        }
    } else {
        std::fs::rename(&tmp, target)?;
    }
    Ok(())
}

/// Strictly reject absolute paths, drive prefixes, parent traversal and NUL bytes.
pub fn safe_relative_path(raw: &str) -> CoreResult<PathBuf> {
    if raw.trim().is_empty() || raw.contains('\0') {
        return Err(CoreError::security("压缩包条目路径为空或包含 NUL 字符"));
    }
    let normalized = raw.replace('\\', "/");
    if normalized.starts_with('/') || normalized.starts_with("//") || normalized.as_bytes().get(1) == Some(&b':') {
        return Err(CoreError::security(format!("拒绝绝对路径或盘符路径条目: {raw}")));
    }
    let mut out = PathBuf::new();
    for comp in Path::new(&normalized).components() {
        match comp {
            Component::Normal(seg) => out.push(seg),
            Component::CurDir => {}
            _ => return Err(CoreError::security(format!("拒绝包含上级目录的路径条目: {raw}"))),
        }
    }
    if out.as_os_str().is_empty() {
        return Err(CoreError::security("路径条目规范化后为空"));
    }
    Ok(out)
}

/// Choose a deterministic aggregation bucket width so long files still stay bounded in memory.
pub fn choose_fine_bucket_sec(duration_sec: f64) -> f64 {
    if !duration_sec.is_finite() || duration_sec <= 0.0 { return 0.1; }
    for step in [0.05, 0.1, 0.2, 0.5, 1.0, 2.0, 5.0, 10.0] {
        if duration_sec / step <= 8000.0 { return step; }
    }
    10.0
}

#[cfg(windows)]
pub fn configure_no_window(cmd: &mut tokio::process::Command) {
    // CREATE_NO_WINDOW prevents black console windows flashing on every FFmpeg call.
    cmd.creation_flags(0x08000000);
}

#[cfg(not(windows))]
pub fn configure_no_window(_cmd: &mut tokio::process::Command) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_rfc_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foob"), "Zm9vYg==");
        assert_eq!(base64_encode(b"fooba"), "Zm9vYmE=");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn sha256_vector() {
        assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn rejects_zip_slip_and_absolute_paths() {
        assert!(safe_relative_path("../../evil.exe").is_err());
        assert!(safe_relative_path("C:\\evil.exe").is_err());
        assert!(safe_relative_path("D:/evil.exe").is_err());
        assert!(safe_relative_path("/etc/passwd").is_err());
        assert!(safe_relative_path("a\\..\\..\\evil").is_err());
        assert!(safe_relative_path("bad\0name").is_err());
        assert_eq!(safe_relative_path("bin/ffmpeg.exe").unwrap(), PathBuf::from("bin/ffmpeg.exe"));
        assert_eq!(safe_relative_path("a/./b").unwrap(), PathBuf::from("a/b"));
    }
}
