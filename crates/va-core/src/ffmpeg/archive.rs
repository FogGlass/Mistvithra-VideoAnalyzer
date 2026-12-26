use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tokio_util::sync::CancellationToken;

use crate::error::{CoreError, CoreResult};
use crate::util::safe_relative_path;

/// Opaque token proving that an archive already passed SHA256 verification.
/// Fields are private and constructor is crate-private; extractors require `&VerifiedArchive`.
#[derive(Debug)]
pub struct VerifiedArchive {
    pub(crate) path: PathBuf,
    pub(crate) sha256: String,
    pub(crate) size_bytes: u64,
}

impl VerifiedArchive {
    pub fn path(&self) -> &Path { &self.path }
    pub fn sha256(&self) -> &str { &self.sha256 }
    pub fn size_bytes(&self) -> u64 { self.size_bytes }
}

pub(crate) fn new_verified_token(path: PathBuf, sha256: String, size_bytes: u64) -> VerifiedArchive {
    VerifiedArchive { path, sha256, size_bytes }
}

const REPARSE_POINT_ATTR: u32 = 0x0400;

fn ensure_contained_parent(staging_root: &Path, dest_file: &Path) -> CoreResult<()> {
    let canon_root = staging_root.canonicalize()?;
    let parent = dest_file.parent().ok_or_else(|| CoreError::security("解压目标缺少父目录"))?;
    std::fs::create_dir_all(parent)?;
    let canon_parent = parent.canonicalize()?;
    if !canon_parent.starts_with(&canon_root) {
        return Err(CoreError::security(format!("解压路径逃逸暂存目录: {}", parent.display())));
    }
    if dest_file.exists() {
        let meta = std::fs::symlink_metadata(dest_file)?;
        if meta.file_type().is_symlink() {
            return Err(CoreError::security("拒绝覆盖符号链接/重解析点文件"));
        }
    }
    Ok(())
}

fn copy_limited<R: Read + ?Sized>(
    reader: &mut R,
    writer: &mut dyn Write,
    cancel: &CancellationToken,
    total_written: &mut u64,
    max_uncompressed: u64,
    files_done_so_far: u64,
    total_unpacked_header: u64,
    progress: &Option<Arc<dyn Fn(u64, u64, u64) + Send + Sync>>,
    last_cb: &mut std::time::Instant,
) -> CoreResult<u64> {
    let mut buf = [0u8; 64 * 1024];
    let mut entry_written = 0u64;
    loop {
        if cancel.is_cancelled() { return Err(CoreError::cancelled()); }
        let n = reader.read(&mut buf).map_err(|e| CoreError::new("EXTRACT_IO", e.to_string()))?;
        if n == 0 { break; }
        entry_written += n as u64;
        *total_written += n as u64;
        if *total_written > max_uncompressed {
            return Err(CoreError::security("解压后总字节数超过安全上限，已中止（防压缩炸弹）"));
        }
        writer.write_all(&buf[..n])?;
        // Report real bytes written INSIDE a file (throttled to ~6x/sec) so multi-hundred-MB
        // solid-block entries never leave the UI frozen on an old counter for a minute.
        if last_cb.elapsed().as_millis() >= 160 {
            if let Some(cb) = progress { cb(*total_written, files_done_so_far, total_unpacked_header); }
            *last_cb = std::time::Instant::now();
        }
    }
    Ok(entry_written)
}

/// Pure synchronous extraction used inside tokio::task::spawn_blocking.
/// `progress(extracted_bytes, total_estimate_or_zero)` is called periodically.
pub fn extract_archive_guarded(
    archive: &VerifiedArchive,
    is_7z: bool,
    staging_dir: &Path,
    max_uncompressed_bytes: u64,
    cancel: CancellationToken,
    // progress callback receives (extracted_bytes_so_far, files_completed, total_uncompressed_header_bytes)
    // — total is the exact sum of entry sizes from the 7z header, never a fake estimate.
    progress: Option<Arc<dyn Fn(u64, u64, u64) + Send + Sync>>,
) -> CoreResult<u64> {
    // Re-verify token's file still matches its recorded size to prevent TOCTOU swap after verification.
    let meta = std::fs::metadata(&archive.path)?;
    if meta.len() != archive.size_bytes {
        return Err(CoreError::security("已验证压缩包在解压前大小发生变化（TOCTOU 防护拒绝解压）"));
    }
    if staging_dir.exists() {
        return Err(CoreError::security("解压暂存目录已存在，拒绝覆盖其他目录"));
    }
    std::fs::create_dir_all(staging_dir)?;

    let available = fs2::available_space(staging_dir).unwrap_or(u64::MAX);
    if available < archive.size_bytes * 3 + 128 * 1024 * 1024 {
        return Err(CoreError::new("DISK_SPACE", "目标磁盘剩余空间不足，无法安全解压 FFmpeg"));
    }

    let total_bytes: Arc<Mutex<u64>> = Arc::new(Mutex::new(0));
    let files_done: Arc<std::sync::atomic::AtomicU64> = Arc::new(std::sync::atomic::AtomicU64::new(0));
    let error_cell: Arc<Mutex<Option<CoreError>>> = Arc::new(Mutex::new(None));
    let mut last_cb = std::time::Instant::now();
    let mut total_unpacked_header: u64 = 0;

    let res: CoreResult<u64> = (|| {
        if is_7z {
            let reader = sevenz_rust::SevenZReader::open(&archive.path, sevenz_rust::Password::empty())
                .map_err(|e| CoreError::new("EXTRACT_7Z", format!("打开 7z 归档失败: {e}")))?;
            let mut reader = reader;
            total_unpacked_header = reader.archive().files.iter().map(|f| f.size).sum();
            reader.for_each_entries(|entry, rdr| {
                if cancel.is_cancelled() { return Ok(false); }
                if error_cell.lock().map(|g| g.is_some()).unwrap_or(true) { return Ok(false); }

                let raw_name = entry.name();
                let rel = match safe_relative_path(raw_name) {
                    Ok(r) => r,
                    Err(e) => {
                        if let Ok(mut g) = error_cell.lock() { *g = Some(e); }
                        return Ok(false);
                    }
                };
                if entry.windows_attributes() & REPARSE_POINT_ATTR != 0 {
                    let e = CoreError::security(format!("归档包含重解析点/链接属性条目，已拒绝: {raw_name}"));
                    if let Ok(mut g) = error_cell.lock() { *g = Some(e); }
                    return Ok(false);
                }

                let dest = staging_dir.join(&rel);
                if entry.is_directory() {
                    if let Err(e) = ensure_contained_parent(staging_dir, &dest.join("__dir_probe")) {
                        if let Ok(mut g) = error_cell.lock() { *g = Some(e); }
                        return Ok(false);
                    }
                    if let Err(e) = std::fs::create_dir_all(&dest) {
                        if let Ok(mut g) = error_cell.lock() { *g = Some(e.into()); }
                        return Ok(false);
                    }
                    return Ok(true);
                }

                if let Err(e) = ensure_contained_parent(staging_dir, &dest) {
                    if let Ok(mut g) = error_cell.lock() { *g = Some(e); }
                    return Ok(false);
                }
                let f = match std::fs::File::create(&dest) {
                    Ok(f) => f,
                    Err(e) => {
                        if let Ok(mut g) = error_cell.lock() { *g = Some(e.into()); }
                        return Ok(false);
                    }
                };
                let mut writer = std::io::BufWriter::new(f);
                let copied = {
                    let mut total_guard = total_bytes.lock().unwrap();
                    let files_now = files_done.load(std::sync::atomic::Ordering::Relaxed);
                    copy_limited(rdr, &mut writer, &cancel, &mut total_guard, max_uncompressed_bytes, files_now, total_unpacked_header, &progress, &mut last_cb)
                };
                match copied {
                    Ok(_n) => {
                        let _ = writer.flush();
                        let done_total = total_bytes.lock().map(|g| *g).unwrap_or(0);
                        let files = files_done.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
                        if let Some(cb) = &progress { cb(done_total, files, total_unpacked_header); }
                        Ok(true)
                    }
                    Err(e) => {
                        if let Ok(mut g) = error_cell.lock() { *g = Some(e); }
                        Ok(false)
                    }
                }
            }).map_err(|e| CoreError::new("EXTRACT_7Z", format!("解压 7z 条目失败: {e}")))?;
        } else {
            let file = std::fs::File::open(&archive.path)?;
            let mut za = zip::ZipArchive::new(file).map_err(|e| CoreError::new("EXTRACT_ZIP", format!("打开 ZIP 失败: {e}")))?;
            let mut total_local = 0u64;
            for i in 0..za.len() {
                if cancel.is_cancelled() { return Err(CoreError::cancelled()); }
                let mut entry = za.by_index(i).map_err(|e| CoreError::new("EXTRACT_ZIP", e.to_string()))?;
                let raw_name = entry.name().to_string();
                let rel = safe_relative_path(&raw_name)?;
                if let Some(mode) = entry.unix_mode() {
                    // S_IFLNK = 0o120000: reject symlinks outright.
                    if mode & 0o170000 == 0o120000 {
                        return Err(CoreError::security(format!("ZIP 包含符号链接条目，已拒绝: {raw_name}")));
                    }
                }
                let dest = staging_dir.join(&rel);
                if entry.is_dir() {
                    ensure_contained_parent(staging_dir, &dest.join("__probe"))?;
                    std::fs::create_dir_all(&dest)?;
                    continue;
                }
                ensure_contained_parent(staging_dir, &dest)?;
                let mut f = std::fs::File::create(&dest)?;
                let files_now = files_done.load(std::sync::atomic::Ordering::Relaxed);
                copy_limited(&mut entry, &mut f, &cancel, &mut total_local, max_uncompressed_bytes, files_now, total_unpacked_header, &progress, &mut last_cb)?;
                f.sync_all()?;
                let files = files_done.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
                if let Some(cb) = &progress { cb(total_local, files, 0); }
            }
            return Ok(total_local);
        }

        if let Some(err) = error_cell.lock().unwrap().take() { return Err(err); }
        if cancel.is_cancelled() { return Err(CoreError::cancelled()); }
        Ok(total_bytes.lock().map(|g| *g).unwrap_or(0))
    })();

    if res.is_err() {
        // Remove only our uniquely-created staging directory after failure/cancel.
        let _ = std::fs::remove_dir_all(staging_dir);
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn token_gates_and_zip_slip_rejected() {
        // Prove an opaque token can only exist after constructing via crate-internal constructor,
        // and a malicious zip-slip archive is rejected before writing outside staging.
        let base = std::env::temp_dir().join(format!("va-zip-guard-{}", crate::util::unique_stamp()));
        std::fs::create_dir_all(&base).unwrap();
        let zip_path = base.join("evil.zip");
        {
            let f = std::fs::File::create(&zip_path).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("../escaped.txt", opts).unwrap();
            zw.write_all(b"should never exist").unwrap();
            zw.finish().unwrap();
        }
        let sha = crate::util::sha256_file_sync(&zip_path).unwrap();
        let size = std::fs::metadata(&zip_path).unwrap().len();
        let token = new_verified_token(zip_path.clone(), sha, size);
        let staging = base.join("staging");
        let cancel = CancellationToken::new();
        let r = extract_archive_guarded(&token, false, &staging, 1024 * 1024, cancel, None);
        assert!(r.is_err(), "zip-slip must be rejected");
        assert!(!base.join("escaped.txt").exists(), "zip-slip must not write outside staging");
        assert!(!staging.exists(), "failed staging must be cleaned");
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn toctou_size_change_blocks_extraction() {
        let base = std::env::temp_dir().join(format!("va-toctou-{}", crate::util::unique_stamp()));
        std::fs::create_dir_all(&base).unwrap();
        let p = base.join("a.zip");
        std::fs::write(&p, b"1234567890").unwrap();
        let token = new_verified_token(p.clone(), "00".repeat(32), 5); // wrong recorded size
        let r = extract_archive_guarded(&token, false, &base.join("s"), 1024, CancellationToken::new(), None);
        assert!(r.is_err());
        std::fs::remove_dir_all(&base).ok();
    }
}
