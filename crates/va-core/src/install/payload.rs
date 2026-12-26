use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use minisign_verify::{PublicKey, Signature};
use tokio_util::sync::CancellationToken;

use super::types::{ManifestFile, PayloadManifest};
use crate::error::{CoreError, CoreResult};
use crate::util::{safe_relative_path, sha256_file_sync, unique_stamp};

const MANIFEST_ENTRY: &str = "manifest.json";
const MAX_MANIFEST_BYTES: u64 = 2 * 1024 * 1024;

fn normalize_rel_key(raw: &str) -> CoreResult<String> {
    let p = safe_relative_path(raw)?;
    Ok(p.to_string_lossy().replace('\\', "/"))
}

fn assert_not_user_data(rel_key: &str) -> CoreResult<()> {
    let lower = rel_key.to_ascii_lowercase();
    let first = lower.split('/').next().unwrap_or("");
    if first == "data" || first == "logs" || first.starts_with(".va-") || first.starts_with(".video-analyzer") {
        return Err(CoreError::security(format!("程序负载禁止包含用户数据或安装器内部目录: {rel_key}")));
    }
    Ok(())
}

pub fn verify_minisign_bytes(bytes: &[u8], signature_text: &str, public_key_text: &str) -> CoreResult<()> {
    let pk = PublicKey::from_base64(public_key_text.trim())
        .or_else(|_| PublicKey::decode(public_key_text))
        .map_err(|e| CoreError::new("PUBKEY_INVALID", format!("minisign 公钥解析失败: {e}")))?;
    let sig = Signature::decode(signature_text)
        .map_err(|e| CoreError::new("SIGNATURE_INVALID", format!("minisign 签名文本解析失败: {e}")))?;
    pk.verify(bytes, &sig, true)
        .map_err(|e| CoreError::new("SIGNATURE_INVALID", format!("minisign 签名验证未通过: {e}")))
}

fn verify_minisign_file(zip_path: &Path, signature_text: &str, public_key_text: &str) -> CoreResult<()> {
    let pk = PublicKey::from_base64(public_key_text.trim())
        .or_else(|_| PublicKey::decode(public_key_text))
        .map_err(|e| CoreError::new("PUBKEY_INVALID", format!("minisign 公钥解析失败: {e}")))?;
    let sig = Signature::decode(signature_text)
        .map_err(|e| CoreError::new("SIGNATURE_INVALID", format!("minisign 签名解析失败: {e}")))?;

    // Prefer streaming pre-hashed verification (constant memory for large payloads).
    match pk.verify_stream(&sig) {
        Ok(mut verifier) => {
            let mut f = std::fs::File::open(zip_path)?;
            let mut buf = [0u8; 64 * 1024];
            loop {
                let n = f.read(&mut buf)?;
                if n == 0 { break; }
                verifier.update(&buf[..n]);
            }
            verifier.finalize().map_err(|e| CoreError::new("SIGNATURE_INVALID", format!("签名验证失败: {e}")))
        }
        Err(_) => {
            let meta = std::fs::metadata(zip_path)?;
            if meta.len() > 512 * 1024 * 1024 { return Err(CoreError::security("非预哈希签名且负载过大，拒绝全量读入验证")); }
            let bytes = std::fs::read(zip_path)?;
            pk.verify(&bytes, &sig, true).map_err(|e| CoreError::new("SIGNATURE_INVALID", format!("签名验证失败: {e}")))
        }
    }
}

fn path_within_staging(staging: &Path, dest: &Path) -> CoreResult<()> {
    let canon_root = staging.canonicalize()?;
    let parent = dest.parent().ok_or_else(|| CoreError::security("缺少父目录"))?;
    std::fs::create_dir_all(parent)?;
    if !parent.canonicalize()?.starts_with(&canon_root) {
        return Err(CoreError::security("负载文件路径逃逸暂存目录"));
    }
    Ok(())
}

pub fn verify_and_extract_payload(
    zip_path: &Path,
    expected_zip_sha256: &str,
    signature_text: Option<&str>,
    public_key_text: Option<&str>,
    allow_unsigned_for_test: bool,
    staging_dir: &Path,
    cancel: CancellationToken,
    progress: Option<Arc<dyn Fn(u64, u64) + Send + Sync>>,
) -> CoreResult<PayloadManifest> {
    if !zip_path.is_file() { return Err(CoreError::invalid("负载包文件不存在")); }
    if cancel.is_cancelled() { return Err(CoreError::cancelled()); }

    // 1. Mandatory outer ZIP SHA256.
    let actual_zip_sha = sha256_file_sync(zip_path)?;
    if !expected_zip_sha256.trim().eq_ignore_ascii_case(&actual_zip_sha) {
        return Err(CoreError::checksum(expected_zip_sha256.trim().to_ascii_lowercase(), &actual_zip_sha));
    }

    // 2. Signature gate (release builds never accept unsigned payloads).
    match public_key_text {
        Some(pk) => {
            let sig = signature_text.ok_or_else(|| CoreError::new("SIGNATURE_MISSING", "已配置签名公钥，但负载缺少签名文件"))?;
            verify_minisign_file(zip_path, sig, pk)?;
        }
        None => {
            if !(allow_unsigned_for_test && cfg!(debug_assertions)) {
                return Err(CoreError::security("发布构建拒绝未签名负载：必须提供 minisign 签名与公钥"));
            }
        }
    }

    if staging_dir.exists() { return Err(CoreError::security("负载暂存目录必须不存在（防覆盖其他文件）")); }
    std::fs::create_dir_all(staging_dir)?;

    let res: CoreResult<PayloadManifest> = (|| {
        let f = std::fs::File::open(zip_path)?;
        let mut za = zip::ZipArchive::new(f).map_err(|e| CoreError::new("PAYLOAD_ZIP", format!("负载 ZIP 无法打开: {e}")))?;
        if za.len() > 50_000 { return Err(CoreError::security("负载 ZIP 条目数量异常过多")); }

        let mut entry_indices: HashMap<String, usize> = HashMap::new();
        for i in 0..za.len() {
            let entry = za.by_index(i).map_err(|e| CoreError::new("PAYLOAD_ZIP", e.to_string()))?;
            let raw_name = entry.name().to_string();
            if let Some(mode) = entry.unix_mode() {
                if mode & 0o170000 == 0o120000 { return Err(CoreError::security(format!("负载包含符号链接: {raw_name}"))); }
            }
            let key = normalize_rel_key(&raw_name)?;
            assert_not_user_data(&key)?;
            entry_indices.insert(key, i);
        }

        // Read manifest with hard byte cap.
        let manifest_text = {
            let mf_idx = *entry_indices.get(MANIFEST_ENTRY).ok_or_else(|| CoreError::security("负载包缺少 manifest.json"))?;
            let entry = za.by_index(mf_idx).map_err(|e| CoreError::new("PAYLOAD_ZIP", e.to_string()))?;
            if entry.size() > MAX_MANIFEST_BYTES { return Err(CoreError::security("manifest.json 超过 2MB 上限")); }
            let mut s = String::new();
            entry.take(MAX_MANIFEST_BYTES + 1).read_to_string(&mut s)?;
            s
        };
        let manifest: PayloadManifest = serde_json::from_str(&manifest_text).map_err(|e| CoreError::parse(format!("负载 manifest 格式错误: {e}")))?;
        if manifest.version.trim().is_empty() { return Err(CoreError::invalid("负载 manifest 版本号为空")); }

        let mut expected_map: BTreeMap<String, ManifestFile> = BTreeMap::new();
        for mf in &manifest.files {
            let key = normalize_rel_key(&mf.path)?;
            assert_not_user_data(&key)?;
            if mf.sha256.len() != 64 || !mf.sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(CoreError::security(format!("清单文件 {key} 的 SHA256 格式非法")));
            }
            if expected_map.insert(key.clone(), ManifestFile { path: key.clone(), size: mf.size, sha256: mf.sha256.to_ascii_lowercase() }).is_some() {
                return Err(CoreError::security(format!("manifest 中存在重复路径: {key}")));
            }
        }

        // Exact set equality: no unlisted DLL side-loading files allowed in ZIP.
        let mut zip_non_dir_files = HashSet::new();
        for (key, idx) in &entry_indices {
            let e = za.by_index(*idx).map_err(|e| CoreError::new("PAYLOAD_ZIP", e.to_string()))?;
            if e.is_dir() || key == MANIFEST_ENTRY { continue; }
            zip_non_dir_files.insert(key.clone());
        }
        let manifest_keys: HashSet<String> = expected_map.keys().cloned().collect();
        let extra: Vec<_> = zip_non_dir_files.difference(&manifest_keys).cloned().collect();
        let missing: Vec<_> = manifest_keys.difference(&zip_non_dir_files).cloned().collect();
        if !extra.is_empty() || !missing.is_empty() {
            return Err(CoreError::security(format!(
                "负载清单与压缩包文件不一致（未登记文件 {:?}，清单缺失 {:?}）——防 DLL 侧加载篡改已拒绝",
                extra.first(), missing.first()
            )));
        }

        let total_files = expected_map.len() as u64;
        for (done, (key, mf)) in expected_map.iter().enumerate() {
            if cancel.is_cancelled() { return Err(CoreError::cancelled()); }
            let idx = *entry_indices.get(key).unwrap();
            let mut entry = za.by_index(idx).map_err(|e| CoreError::new("PAYLOAD_ZIP", e.to_string()))?;
            if entry.size() != mf.size { return Err(CoreError::security(format!("文件 {key} 解压大小与清单不符"))); }
            let dest = staging_dir.join(safe_relative_path(key)?);
            path_within_staging(staging_dir, &dest)?;
            let mut out = std::fs::File::create(&dest)?;
            let mut hasher = sha2::Sha256::new();
            use sha2::Digest;
            let mut buf = [0u8; 64 * 1024];
            let mut written = 0u64;
            loop {
                if cancel.is_cancelled() { return Err(CoreError::cancelled()); }
                let n = entry.read(&mut buf)?;
                if n == 0 { break; }
                hasher.update(&buf[..n]);
                out.write_all(&buf[..n])?;
                written += n as u64;
            }
            out.sync_all()?;
            let digest = hex::encode(hasher.finalize());
            if written != mf.size || digest != mf.sha256 {
                return Err(CoreError::security(format!("文件 {key} 解压后 SHA256 与签名清单不一致")));
            }
            if let Some(cb) = &progress { cb((done + 1) as u64, total_files); }
        }

        Ok(manifest)
    })();

    if res.is_err() { let _ = std::fs::remove_dir_all(staging_dir); }
    res
}

pub fn inspect_payload_manifest_only(zip_path: &Path) -> CoreResult<PayloadManifest> {
    let f = std::fs::File::open(zip_path)?;
    let mut za = zip::ZipArchive::new(f).map_err(|e| CoreError::new("PAYLOAD_ZIP", format!("负载 ZIP 无法打开: {e}")))?;
    let mut entry_keys = HashSet::new();
    for i in 0..za.len() {
        let e = za.by_index(i).map_err(|e| CoreError::new("PAYLOAD_ZIP", e.to_string()))?;
        if let Some(mode) = e.unix_mode() {
            if mode & 0o170000 == 0o120000 { return Err(CoreError::security("负载包含符号链接")); }
        }
        let key = normalize_rel_key(e.name())?;
        assert_not_user_data(&key)?;
        if !e.is_dir() { entry_keys.insert(key); }
    }
    let mf_idx = za_index_of_manifest(&mut za)?;
    let entry = za.by_index(mf_idx).map_err(|e| CoreError::new("PAYLOAD_ZIP", e.to_string()))?;
    if entry.size() > MAX_MANIFEST_BYTES { return Err(CoreError::security("manifest 过大")); }
    let mut text = String::new();
    entry.take(MAX_MANIFEST_BYTES + 1).read_to_string(&mut text)?;
    let manifest: PayloadManifest = serde_json::from_str(&text)?;
    let mut mkeys = HashSet::new();
    for f in &manifest.files {
        let k = normalize_rel_key(&f.path)?;
        assert_not_user_data(&k)?;
        mkeys.insert(k);
    }
    let non_manifest: HashSet<String> = entry_keys.into_iter().filter(|k| k != MANIFEST_ENTRY).collect();
    if non_manifest != mkeys { return Err(CoreError::security("负载清单与实际文件列表不一致")); }
    Ok(manifest)
}

fn za_index_of_manifest(za: &mut zip::ZipArchive<std::fs::File>) -> CoreResult<usize> {
    for i in 0..za.len() {
        let e = za.by_index(i).map_err(|e| CoreError::new("PAYLOAD_ZIP", e.to_string()))?;
        if !e.is_dir() && e.name() == MANIFEST_ENTRY { return Ok(i); }
    }
    Err(CoreError::security("负载缺少 manifest.json"))
}

pub fn pack_payload_zip(source_dir: &Path, out_zip: &Path) -> CoreResult<(String, PayloadManifest)> {
    fn collect(dir: &Path, root: &Path, files: &mut BTreeMap<String, PathBuf>) -> CoreResult<()> {
        for e in std::fs::read_dir(dir)? {
            let e = e?;
            let p = e.path();
            let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
            let rel = p.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
            let top = rel.split('/').next().unwrap_or("").to_ascii_lowercase();
            if top == "data" || top == "logs" || name.starts_with(".va-") || name.starts_with(".video-analyzer") || rel == MANIFEST_ENTRY { continue; }
            let meta = std::fs::symlink_metadata(&p)?;
            if meta.file_type().is_symlink() { continue; }
            if meta.is_dir() { collect(&p, root, files)?; }
            else if meta.is_file() { files.insert(rel, p); }
        }
        Ok(())
    }

    let mut map = BTreeMap::new();
    collect(source_dir, source_dir, &mut map)?;
    if map.is_empty() { return Err(CoreError::invalid("待打包目录为空")); }

    let mut mf_files = Vec::new();
    for (rel, p) in &map {
        mf_files.push(ManifestFile { path: rel.clone(), size: std::fs::metadata(p)?.len(), sha256: sha256_file_sync(p)? });
    }
    let version = map.iter().find(|(k, _)| k.ends_with("VERSION.txt")).and_then(|(_, p)| std::fs::read_to_string(p).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "0.1.0".to_string());
    let manifest = PayloadManifest { version, created_at_unix: crate::util::now_unix_secs(), files: mf_files };

    if let Some(parent) = out_zip.parent() { std::fs::create_dir_all(parent)?; }
    let tmp_zip = out_zip.with_extension(format!("zip.tmp-{}", unique_stamp()));
    {
        let f = std::fs::File::create(&tmp_zip)?;
        let mut zw = zip::ZipWriter::new(f);
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for (rel, p) in &map {
            zw.start_file(rel, opts).map_err(|e| CoreError::new("PAYLOAD_PACK", e.to_string()))?;
            let mut src = std::fs::File::open(p)?;
            std::io::copy(&mut src, &mut zw)?;
        }
        zw.start_file(MANIFEST_ENTRY, opts).map_err(|e| CoreError::new("PAYLOAD_PACK", e.to_string()))?;
        let mb = serde_json::to_vec_pretty(&manifest)?;
        zw.write_all(&mb)?;
        zw.finish().map_err(|e| CoreError::new("PAYLOAD_PACK", e.to_string()))?;
    }
    std::fs::rename(&tmp_zip, out_zip)?;
    let sha = sha256_file_sync(out_zip)?;
    Ok((sha, manifest))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn official_minisign_vector_verifies_and_rejects_tamper() {
        let pk = "RWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3";
        let sig = "untrusted comment: signature from minisign secret key\nRWQf6LRCGA9i59SLOFxz6NxvASXDJeRtuZykwQepbDEGt87ig1BNpWaVWuNrm73YiIiJbq71Wi+dP9eKL8OC351vwIasSSbXxwA=\ntrusted comment: timestamp:1555779966\tfile:test\nQtKMXWyYcwdpZAlPF7tE2ENJkRd1ujvKjlj1m9RtHTBnZPa5WKU5uWRs5GoP5M/VqE81QFuMKI5k/SfNQUaOAA==";
        assert!(verify_minisign_bytes(b"test", sig, pk).is_ok());
        assert!(verify_minisign_bytes(b"Test", sig, pk).is_err());
    }

    #[test]
    fn release_rule_refuses_unsigned_even_with_matching_sha() {
        let base = std::env::temp_dir().join(format!("va-sign-rule-{}", unique_stamp()));
        let src = base.join("src");
        std::fs::create_dir_all(&src).unwrap();
        std::fs::write(src.join("app.exe"), b"fake binary bytes").unwrap();
        let zip = base.join("p.zip");
        let (sha, _) = pack_payload_zip(&src, &zip).unwrap();
        let staging = base.join("stage");
        let r = verify_and_extract_payload(&zip, &sha, None, None, false, &staging, CancellationToken::new(), None);
        assert!(r.is_err(), "unsigned payload must be refused when allow_unsigned_for_test is false");
        assert!(!staging.exists());
        std::fs::remove_dir_all(&base).ok();
    }
}
