use std::collections::BTreeSet;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use sha2::{Digest, Sha256};
use tokio_util::sync::CancellationToken;

use super::payload::verify_and_extract_payload;
use super::system_integration::{NoopSystemIntegration, SystemIntegration};
use super::types::*;
use crate::error::{CoreError, CoreResult};
use crate::util::{atomic_write_bytes, now_unix_secs, safe_relative_path, unique_stamp};

pub const MARKER_FILE: &str = ".video-analyzer-install";
pub const MANIFEST_STATE_FILE: &str = ".video-analyzer-manifest.json";

pub fn is_reparse_or_symlink(meta: &std::fs::Metadata) -> bool {
    if meta.file_type().is_symlink() { return true; }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        return meta.file_attributes() & 0x0400 != 0; // FILE_ATTRIBUTE_REPARSE_POINT (covers junctions)
    }
    #[allow(unreachable_code)]
    false
}

pub fn validate_install_dir_lexical(install_dir: &Path) -> CoreResult<PathBuf> {
    if install_dir.as_os_str().is_empty() { return Err(CoreError::invalid("安装目录为空")); }
    let abs = if install_dir.is_absolute() { install_dir.to_path_buf() } else { std::env::current_dir()?.join(install_dir) };
    let mut clean = PathBuf::new();
    for c in abs.components() {
        match c {
            Component::ParentDir => { clean.pop(); }
            Component::CurDir => {}
            _ => clean.push(c.as_os_str()),
        }
    }
    if clean.parent().is_none() { return Err(CoreError::security("拒绝将磁盘根目录作为安装目录")); }
    let low = clean.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
    for forbidden in [
        "c:\\windows", "c:\\program files", "c:\\program files (x86)", "c:\\users",
        "c:\\", "d:\\", "e:\\", "f:\\", "g:\\",
        "e:\\workbuddy projects",
    ] {
        if low == forbidden { return Err(CoreError::security(format!("安装目录不能是系统或工作区根目录: {}", clean.display()))); }
    }
    Ok(clean)
}

fn assert_nonempty_owned_or_empty(install_dir: &Path) -> CoreResult<()> {
    if install_dir.exists() {
        if !install_dir.is_dir() { return Err(CoreError::invalid("目标安装路径已存在且不是目录")); }
        if !install_dir.join(MARKER_FILE).is_file() {
            // Non-managed directories may ONLY contain pre-existing user data/ or logs/ directories (e.g. settings.json
            // written by maintenance GUI before install). Payload manifests strictly forbid data/ and logs/ entries
            // (assert_not_user_data in payload.rs), so those directories can NEVER collide with program files.
            for entry in std::fs::read_dir(install_dir)? {
                let e = entry?;
                let name = e.file_name().to_string_lossy().to_lowercase();
                if name != "data" && name != "logs" {
                    return Err(CoreError::security("目标目录非空且不属于 Video Analyzer 受管安装目录，已拒绝覆盖（保护已有文件）"));
                }
                let meta = std::fs::symlink_metadata(e.path())?;
                if !meta.is_dir() || is_reparse_or_symlink(&meta) {
                    return Err(CoreError::security("目标目录中的 data/logs 不是普通目录，已拒绝写入以保护链接目标"));
                }
            }
        }
    }
    Ok(())
}

struct AppliedItem {
    dest: PathBuf,
    tmp_new: PathBuf,
    aside_old: Option<PathBuf>,
}

fn rollback_applied(applied: &[AppliedItem], obsolete_asides: &[(PathBuf, PathBuf)]) {
    for item in applied.iter().rev() {
        if item.dest.exists() { let _ = std::fs::remove_file(&item.dest); }
        if item.tmp_new.exists() { let _ = std::fs::remove_file(&item.tmp_new); }
        if let Some(old) = &item.aside_old {
            if old.exists() { let _ = std::fs::rename(old, &item.dest); }
        }
    }
    for (aside, orig) in obsolete_asides.iter().rev() {
        if aside.exists() { let _ = std::fs::rename(aside, orig); }
    }
}

fn copy_verified_to_tmp(src: &Path, tmp_dest: &Path, expected_size: u64, expected_sha: &str, cancel: &CancellationToken) -> CoreResult<()> {
    let mut inp = std::fs::File::open(src)?;
    let mut out = std::fs::File::create(tmp_dest)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut written = 0u64;
    loop {
        if cancel.is_cancelled() { let _ = std::fs::remove_file(tmp_dest); return Err(CoreError::cancelled()); }
        let n = inp.read(&mut buf)?;
        if n == 0 { break; }
        hasher.update(&buf[..n]);
        out.write_all(&buf[..n])?;
        written += n as u64;
    }
    out.sync_all()?;
    let digest = hex::encode(hasher.finalize());
    if written != expected_size || digest != expected_sha.to_ascii_lowercase() {
        let _ = std::fs::remove_file(tmp_dest);
        return Err(CoreError::security(format!("安装文件 {} 写入校验不一致，已中止并回滚", src.display())));
    }
    Ok(())
}

pub fn execute_install(
    manifest: &PayloadManifest,
    prepared_dir: &Path,
    opts: &InstallOptions,
    integration: &dyn SystemIntegration,
    progress: Arc<dyn Fn(InstallProgress) + Send + Sync>,
    cancel: CancellationToken,
) -> CoreResult<InstallReport> {
    let install_dir = validate_install_dir_lexical(&opts.install_dir)?;
    assert_nonempty_owned_or_empty(&install_dir)?;
    if !prepared_dir.is_dir() { return Err(CoreError::invalid("已验证负载暂存目录不存在")); }

    let parent = install_dir.parent().ok_or_else(|| CoreError::security("安装目录缺少父目录"))?;
    std::fs::create_dir_all(parent)?;
    std::fs::create_dir_all(&install_dir)?;

    // Validate every manifest relative path once more and sort for deterministic transactions.
    let mut entries: Vec<(String, &ManifestFile)> = Vec::new();
    let mut seen = BTreeSet::new();
    for mf in &manifest.files {
        let rel = safe_relative_path(&mf.path)?.to_string_lossy().replace('\\', "/");
        let top = rel.split('/').next().unwrap_or("").to_ascii_lowercase();
        if top == "data" || top == "logs" || rel.starts_with(".video-analyzer") || rel.starts_with(".va-") {
            return Err(CoreError::security(format!("程序文件清单包含受保护路径: {rel}")));
        }
        if !seen.insert(rel.clone()) { return Err(CoreError::invalid(format!("重复清单路径: {rel}"))); }
        let src = prepared_dir.join(safe_relative_path(&rel)?);
        if !src.is_file() { return Err(CoreError::security(format!("暂存目录缺少清单文件: {rel}"))); }
        entries.push((rel, mf));
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0));

    progress(InstallProgress { stage: "init".into(), percent: Some(2.0), message: "初始化安装事务".into(), files_done: 0, files_total: entries.len() as u64 });
    let total_bytes: u64 = entries.iter().map(|(_, m)| m.size).sum();
    let avail = fs2::available_space(parent).unwrap_or(u64::MAX);
    progress(InstallProgress { stage: "check_env".into(), percent: Some(6.0), message: format!("检查系统环境与磁盘空间（可用 {} MB）", avail / 1_048_576), files_done: 0, files_total: entries.len() as u64 });
    if avail < total_bytes * 2 + 50 * 1024 * 1024 {
        return Err(CoreError::new("DISK_SPACE", "安装目录所在磁盘可用空间不足"));
    }
    progress(InstallProgress { stage: "prepare".into(), percent: Some(10.0), message: "负载哈希与签名已验证，准备写入程序文件".into(), files_done: 0, files_total: entries.len() as u64 });

    let mut applied: Vec<AppliedItem> = Vec::new();
    let mut obsolete_asides: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut all_asides_to_delete_after_commit: Vec<PathBuf> = Vec::new();

    progress(InstallProgress { stage: "install_main".into(), percent: Some(12.0), message: "开始写入主程序文件".into(), files_done: 0, files_total: entries.len() as u64 });
    for (done, (rel, mf)) in entries.iter().enumerate() {
        if cancel.is_cancelled() {
            rollback_applied(&applied, &obsolete_asides);
            let _ = std::fs::remove_dir_all(&prepared_dir.join("__unused"));
            return Err(CoreError::cancelled());
        }
        let dest = install_dir.join(safe_relative_path(rel)?);
        if dest.exists() {
            let meta = std::fs::symlink_metadata(&dest)?;
            if is_reparse_or_symlink(&meta) {
                rollback_applied(&applied, &obsolete_asides);
                return Err(CoreError::security(format!("拒绝覆盖符号链接/重解析点文件: {}", dest.display())));
            }
        }
        if let Some(p) = dest.parent() { std::fs::create_dir_all(p)?; }

        let tmp_new = dest.with_file_name(format!(".va-new-{}", unique_stamp()));
        let aside_old = if dest.exists() {
            let aside = dest.with_file_name(format!(".va-old-{}", unique_stamp()));
            if let Err(e) = std::fs::rename(&dest, &aside) {
                rollback_applied(&applied, &obsolete_asides);
                return Err(CoreError::task(format!("无法替换文件（可能 Video Analyzer 仍在运行，文件被占用）：{} ({e})", dest.display())));
            }
            Some(aside)
        } else { None };

        applied.push(AppliedItem { dest: dest.clone(), tmp_new: tmp_new.clone(), aside_old: aside_old.clone() });
        let src = prepared_dir.join(safe_relative_path(rel)?);
        if let Err(e) = copy_verified_to_tmp(&src, &tmp_new, mf.size, &mf.sha256, &cancel).and_then(|_| {
            std::fs::rename(&tmp_new, &dest)?;
            Ok(())
        }) {
            rollback_applied(&applied, &obsolete_asides);
            return Err(e);
        }
        if let Some(old) = aside_old { all_asides_to_delete_after_commit.push(old); }

        progress(InstallProgress {
            stage: "install_main".into(),
            percent: Some(12.0 + 78.0 * ((done + 1) as f64 / entries.len().max(1) as f64)),
            message: format!("已写入 {} / {} 个程序文件", done + 1, entries.len()),
            files_done: (done + 1) as u64, files_total: entries.len() as u64,
        });
    }

    // Handle obsolete files from previous install manifest (rename aside until commit).
    let state_manifest_path = install_dir.join(MANIFEST_STATE_FILE);
    if state_manifest_path.is_file() {
        if let Ok(text) = std::fs::read_to_string(&state_manifest_path) {
            if let Ok(old_mf) = serde_json::from_str::<PayloadManifest>(&text) {
                for old in old_mf.files {
                    if let Ok(rel_p) = safe_relative_path(&old.path) {
                        let key = rel_p.to_string_lossy().replace('\\', "/");
                        if !seen.contains(&key) {
                            let old_dest = install_dir.join(&rel_p);
                            if old_dest.is_file() {
                                let aside = old_dest.with_file_name(format!(".va-obsolete-{}", unique_stamp()));
                                if std::fs::rename(&old_dest, &aside).is_ok() {
                                    obsolete_asides.push((aside.clone(), old_dest));
                                    all_asides_to_delete_after_commit.push(aside);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let mut shortcuts_created = 0u64;
    let mut registry_registered = false;
    let mut notes = Vec::new();
    progress(InstallProgress { stage: "shortcuts".into(), percent: Some(93.0), message: "处理快捷方式与卸载登记".into(), files_done: entries.len() as u64, files_total: entries.len() as u64 });

    if opts.allow_registry_and_shortcuts {
        match integration.create_shortcuts(&install_dir, opts.create_desktop_shortcut, opts.create_start_shortcut) {
            Ok(list) => { shortcuts_created = list.len() as u64; }
            Err(e) => {
                rollback_applied(&applied, &obsolete_asides);
                return Err(CoreError::new("SHORTCUT_FAILED", format!("创建快捷方式失败，已回滚程序文件: {}", e.message)));
            }
        }
        if let Err(e) = integration.register_uninstall(&install_dir, &manifest.version) {
            rollback_applied(&applied, &obsolete_asides);
            return Err(CoreError::new("REGISTRY_FAILED", format!("注册卸载信息失败，已回滚程序文件: {}", e.message)));
        }
        registry_registered = true;
    } else {
        notes.push("沙箱安全模式：未写注册表、未创建桌面或开始菜单快捷方式".into());
        progress(InstallProgress { stage: "shortcuts".into(), percent: Some(95.0), message: "沙箱模式：跳过注册表与快捷方式写入".into(), files_done: entries.len() as u64, files_total: entries.len() as u64 });
    }

    // Commit metadata markers atomically after every file succeeded.
    let marker_json = serde_json::json!({ "product": "Video Analyzer", "version": manifest.version, "installedAtUnix": now_unix_secs() });
    if let Err(e) = atomic_write_bytes(&install_dir.join(MARKER_FILE), &serde_json::to_vec_pretty(&marker_json).unwrap())
        .and_then(|_| atomic_write_bytes(&state_manifest_path, &serde_json::to_vec_pretty(manifest).unwrap()))
    {
        if !opts.allow_registry_and_shortcuts {
            // Sandbox mode never touched system state; restore files.
        }
        rollback_applied(&applied, &obsolete_asides);
        return Err(e);
    }

    // Commit complete: clean old-aside files and obsolete program files (never user files).
    for p in &all_asides_to_delete_after_commit {
        let _ = std::fs::remove_file(p);
    }

    progress(InstallProgress { stage: "complete".into(), percent: Some(100.0), message: "安装完成".into(), files_done: entries.len() as u64, files_total: entries.len() as u64 });
    Ok(InstallReport {
        install_dir, version: manifest.version.clone(), files_installed: entries.len() as u64,
        shortcuts_created, registry_registered, notes,
    })
}

pub fn install_from_zip(
    zip_path: &Path,
    expected_zip_sha256: &str,
    signature_text: Option<&str>,
    public_key_text: Option<&str>,
    allow_unsigned_for_test: bool,
    opts: &InstallOptions,
    progress: Arc<dyn Fn(InstallProgress) + Send + Sync>,
    cancel: CancellationToken,
) -> CoreResult<InstallReport> {
    let install_dir = validate_install_dir_lexical(&opts.install_dir)?;
    assert_nonempty_owned_or_empty(&install_dir)?;
    let parent = install_dir.parent().unwrap().to_path_buf();
    std::fs::create_dir_all(&parent)?;
    let staging = parent.join(format!(".va-prep-{}", unique_stamp()));

    // Choose integration adapter: strict Noop unless caller explicitly enabled HKCU mode.
    let hkcu = super::system_integration::HkcuSystemIntegration;
    let noop = NoopSystemIntegration;
    let integration: &dyn SystemIntegration = if opts.allow_registry_and_shortcuts { &hkcu } else { &noop };

    let prog_clone = progress.clone();
    let ex_manifest = verify_and_extract_payload(
        zip_path, expected_zip_sha256, signature_text, public_key_text, allow_unsigned_for_test,
        &staging, cancel.clone(),
        Some(Arc::new(move |done, total| {
            prog_clone(InstallProgress { stage: "prepare".into(), percent: Some((done as f64 / total.max(1) as f64) * 10.0), message: format!("校验并解压负载文件 {done}/{total}"), files_done: done, files_total: total });
        })),
    );

    let manifest = match ex_manifest {
        Ok(m) => m,
        Err(e) => { let _ = std::fs::remove_dir_all(&staging); return Err(e); }
    };
    let result = execute_install(&manifest, &staging, opts, integration, progress, cancel);
    if result.is_ok() { let _ = std::fs::remove_dir_all(&staging); }
    else { let _ = std::fs::remove_dir_all(&staging); }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::install::payload::pack_payload_zip;

    fn make_tree(root: &Path, version_file_text: &str, extra_name: &str, extra_bytes: &[u8]) {
        std::fs::create_dir_all(root).unwrap();
        std::fs::write(root.join("VideoAnalyzer.exe"), version_file_text.as_bytes()).unwrap();
        std::fs::write(root.join("VERSION.txt"), version_file_text.as_bytes()).unwrap();
        std::fs::create_dir_all(root.join("resources")).unwrap();
        std::fs::write(root.join("resources").join(extra_name), extra_bytes).unwrap();
        // Simulated user data that pack_payload_zip must EXCLUDE from program payload.
        std::fs::create_dir_all(root.join("data")).unwrap();
        std::fs::write(root.join("data").join("settings.json"), b"user prefs - must not package").unwrap();
    }

    fn run_zip(zip: &Path, sha: &str, dir: &Path) -> CoreResult<InstallReport> {
        install_from_zip(
            zip, sha, None, None, true,
            &InstallOptions { install_dir: dir.to_path_buf(), allow_registry_and_shortcuts: false, create_desktop_shortcut: false, create_start_shortcut: false },
            Arc::new(|_| {}), CancellationToken::new(),
        )
    }

    #[test]
    fn install_update_preserve_user_data_and_refuse_unowned_nonempty_dir() {
        let base = std::env::temp_dir().join(format!("va-inst-test-{}", unique_stamp()));
        let src1 = base.join("src1");
        let src2 = base.join("src2");
        make_tree(&src1, "0.1.0", "old.dll", b"old-dll-v1");
        make_tree(&src2, "0.2.0", "new.dll", b"new-dll-v2"); // old.dll obsolete, new.dll added

        let zip1 = base.join("p1.zip");
        let zip2 = base.join("p2.zip");
        let (sha1, _) = pack_payload_zip(&src1, &zip1).unwrap();
        let (sha2, mf2) = pack_payload_zip(&src2, &zip2).unwrap();
        assert!(mf2.files.iter().all(|f| !f.path.starts_with("data/")), "payload packager must exclude user data");

        // Non-managed target containing only data/settings.json (written by maintenance before install) must succeed and keep data intact.
        let pre_data_target = base.join("pre-data-target");
        std::fs::create_dir_all(pre_data_target.join("data")).unwrap();
        std::fs::write(pre_data_target.join("data").join("settings.json"), b"pre-install theme/font settings").unwrap();
        let rp = run_zip(&zip1, &sha1, &pre_data_target).unwrap();
        assert_eq!(rp.version, "0.1.0");
        assert_eq!(std::fs::read_to_string(pre_data_target.join("data").join("settings.json")).unwrap(), "pre-install theme/font settings");

        // Non-managed target containing an ordinary personal file MUST still be rejected with zero files written.
        let personal_target = base.join("personal-target");
        std::fs::create_dir_all(&personal_target).unwrap();
        std::fs::write(personal_target.join("important.docx"), b"do not touch").unwrap();
        let err = run_zip(&zip1, &sha1, &personal_target).unwrap_err();
        assert_eq!(err.code, "SECURITY_REJECTED");
        assert_eq!(std::fs::read_to_string(personal_target.join("important.docx")).unwrap(), "do not touch");
        assert!(!personal_target.join("VideoAnalyzer.exe").exists());

        let target = base.join("installed").join("VideoAnalyzer");
        let r1 = run_zip(&zip1, &sha1, &target).unwrap();
        assert_eq!(r1.files_installed, 3); // exe + VERSION.txt + resources/old.dll = 3
        assert!(target.join("resources/old.dll").exists());

        // User creates settings & analysis record inside target.
        std::fs::create_dir_all(target.join("data")).unwrap();
        std::fs::write(target.join("data").join("settings.json"), b"precious user settings").unwrap();
        std::fs::create_dir_all(target.join("data").join("records")).unwrap();
        std::fs::write(target.join("data").join("records").join("r1.json"), b"user analysis").unwrap();

        // Unrelated non-empty folder must not be overwritten.
        let stranger = base.join("stranger");
        std::fs::create_dir_all(&stranger).unwrap();
        std::fs::write(stranger.join("important.txt"), b"do not touch").unwrap();
        assert!(run_zip(&zip2, &sha2, &stranger).is_err());
        assert_eq!(std::fs::read_to_string(stranger.join("important.txt")).unwrap(), "do not touch");

        // Update v1 -> v2.
        let r2 = run_zip(&zip2, &sha2, &target).unwrap();
        assert!(!r2.registry_registered && r2.shortcuts_created == 0);
        assert!(!target.join("resources/old.dll").exists(), "obsolete program file removed");
        assert_eq!(std::fs::read_to_string(target.join("resources/new.dll")).unwrap(), "new-dll-v2");
        assert_eq!(std::fs::read_to_string(target.join("data/settings.json")).unwrap(), "precious user settings");
        assert_eq!(std::fs::read_to_string(target.join("data/records/r1.json")).unwrap(), "user analysis");

        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn tamper_midway_during_write_triggers_full_rollback() {
        use crate::install::system_integration::NoopSystemIntegration;
        let base = std::env::temp_dir().join(format!("va-rb-test-{}", unique_stamp()));
        let src1 = base.join("src1");
        let src2 = base.join("src2");
        std::fs::create_dir_all(&src1).unwrap();
        std::fs::create_dir_all(&src2).unwrap();
        std::fs::write(src1.join("a_first.exe"), b"V1-FIRST").unwrap();
        std::fs::write(src1.join("z_last.exe"), b"V1-LAST").unwrap();
        std::fs::write(src1.join("VERSION.txt"), b"0.1.0").unwrap();
        std::fs::write(src2.join("a_first.exe"), b"V2-FIRST").unwrap();
        std::fs::write(src2.join("z_last.exe"), b"V2-LAST").unwrap();
        std::fs::write(src2.join("VERSION.txt"), b"0.2.0").unwrap();

        let zip1 = base.join("p1.zip");
        let (sha1, _) = pack_payload_zip(&src1, &zip1).unwrap();
        let target = base.join("install");
        run_zip(&zip1, &sha1, &target).unwrap();

        // Build a prepared staging dir matching manifest2, then tamper z_last.exe AFTER manifest creation.
        // a_first.exe sorts first and IS published before z_last.exe fails per-file SHA verification.
        let prep2 = base.join("prep2");
        make_tree(&prep2, "0.2.0", "unused.bin", b"placeholder");
        std::fs::write(prep2.join("a_first.exe"), b"V2-FIRST").unwrap();
        std::fs::write(prep2.join("z_last.exe"), b"V2-LAST").unwrap();
        std::fs::write(prep2.join("VERSION.txt"), b"0.2.0").unwrap();
        // Manifest hashes computed from clean src2; then tamper prepared z_last.exe.
        let (_, mf2) = pack_payload_zip(&src2, &base.join("p2.zip")).unwrap();
        std::fs::write(prep2.join("z_last.exe"), b"TAMPERED-PAYLOAD-BYTES").unwrap();
        // Remove extra unused.bin from prepared staging since mf2 only has 3 files and execute_install iterates mf2 only.
        std::fs::remove_file(prep2.join("resources").join("unused.bin")).ok();

        let r2 = execute_install(
            &mf2, &prep2,
            &InstallOptions { install_dir: target.clone(), allow_registry_and_shortcuts: false, create_desktop_shortcut: false, create_start_shortcut: false },
            &NoopSystemIntegration, Arc::new(|_| {}), CancellationToken::new(),
        );
        assert!(r2.is_err(), "tampered file hash mismatch must abort install");
        assert_eq!(std::fs::read_to_string(target.join("a_first.exe")).unwrap(), "V1-FIRST", "earlier published file must be rolled back to V1");
        assert_eq!(std::fs::read_to_string(target.join("z_last.exe")).unwrap(), "V1-LAST");
        assert_eq!(std::fs::read_to_string(target.join("VERSION.txt")).unwrap(), "0.1.0");
        let leftovers: Vec<_> = std::fs::read_dir(&target).unwrap().filter_map(|e| e.ok()).filter(|e| e.file_name().to_string_lossy().starts_with(".va-")).collect();
        assert!(leftovers.is_empty(), "rollback left temp files: {leftovers:?}");
        std::fs::remove_dir_all(&base).ok();
    }
}
