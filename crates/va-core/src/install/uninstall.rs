use std::path::{Path, PathBuf};
use std::sync::Arc;

use super::execute::{is_reparse_or_symlink, validate_install_dir_lexical, MANIFEST_STATE_FILE, MARKER_FILE};
use super::system_integration::{HkcuSystemIntegration, SystemIntegration};
use super::types::{PayloadManifest, UninstallCategoryPlan, UninstallProgress, UninstallReport, UninstallSelection, InstallationSummary};
use crate::error::{CoreError, CoreResult};
use crate::paths::AppPaths;

fn path_size_no_follow(path: &Path) -> u64 {
    let Ok(meta) = std::fs::symlink_metadata(path) else { return 0; };
    if is_reparse_or_symlink(&meta) { return 0; }
    if meta.is_file() { return meta.len(); }
    if meta.is_dir() {
        let mut sum = 0;
        if let Ok(rd) = std::fs::read_dir(path) {
            for e in rd.flatten() { sum += path_size_no_follow(&e.path()); }
        }
        return sum;
    }
    0
}

fn load_state_manifest(install_dir: &Path) -> Option<PayloadManifest> {
    let text = std::fs::read_to_string(install_dir.join(MANIFEST_STATE_FILE)).ok()?;
    serde_json::from_str(&text).ok()
}

fn program_paths(install_dir: &Path) -> Vec<PathBuf> {
    let mut list = Vec::new();
    if let Some(m) = load_state_manifest(install_dir) {
        for f in m.files {
            if let Ok(rel) = crate::util::safe_relative_path(&f.path) {
                let p = install_dir.join(rel);
                if p.is_file() { list.push(p); }
            }
        }
    } else {
        // Fallback before manifest state exists: well-known program binary names only.
        for name in ["VideoAnalyzer.exe", "VideoAnalyzer-Maintenance.exe"] {
            let p = install_dir.join(name);
            if p.is_file() { list.push(p); }
        }
    }
    for meta in [install_dir.join(MANIFEST_STATE_FILE), install_dir.join(MARKER_FILE)] {
        if meta.is_file() { list.push(meta); }
    }
    list.sort();
    list.dedup();
    list
}

fn categories_for(install_dir: &Path, sel: &UninstallSelection) -> Vec<UninstallCategoryPlan> {
    let data_root = install_dir.join("data");
    let paths = AppPaths::new(&data_root);
    let fonts_dir = paths.font_library_dir().parent().map(|p| p.to_path_buf()).unwrap_or(data_root.join("fonts"));
    let records_dir = data_root.join("records");
    let cache_dir = data_root.join("cache");

    vec![
        UninstallCategoryPlan {
            id: "program".into(), label: "主程序文件".into(), paths: program_paths(install_dir),
            bytes: program_paths(install_dir).iter().map(|p| path_size_no_follow(p)).sum(), is_protected: false, remove: true,
        },
        UninstallCategoryPlan {
            id: "shortcuts".into(), label: "桌面与开始菜单快捷方式".into(), paths: Vec::new(),
            bytes: 0, is_protected: false, remove: sel.remove_shortcuts,
        },
        UninstallCategoryPlan {
            id: "ffmpeg".into(), label: "FFmpeg 运行环境".into(), paths: vec![paths.ffmpeg_root()],
            bytes: path_size_no_follow(&paths.ffmpeg_root()), is_protected: true, remove: sel.remove_ffmpeg,
        },
        UninstallCategoryPlan {
            id: "settings".into(), label: "用户配置与导入字体".into(), paths: vec![paths.settings_file(), fonts_dir.clone()],
            bytes: path_size_no_follow(&paths.settings_file()) + path_size_no_follow(&fonts_dir), is_protected: true, remove: sel.remove_settings,
        },
        UninstallCategoryPlan {
            id: "records".into(), label: "分析记录".into(), paths: vec![records_dir.clone()],
            bytes: path_size_no_follow(&records_dir), is_protected: true, remove: sel.remove_records,
        },
        UninstallCategoryPlan {
            id: "exports".into(), label: "导出的报告与 CSV".into(), paths: vec![paths.exports_dir()],
            bytes: path_size_no_follow(&paths.exports_dir()), is_protected: true, remove: sel.remove_exports,
        },
        UninstallCategoryPlan {
            id: "cache".into(), label: "缓存文件".into(), paths: vec![cache_dir.clone()],
            bytes: path_size_no_follow(&cache_dir), is_protected: true, remove: sel.remove_cache,
        },
        UninstallCategoryPlan {
            id: "logs".into(), label: "日志文件".into(), paths: vec![paths.logs_dir()],
            bytes: path_size_no_follow(&paths.logs_dir()), is_protected: true, remove: sel.remove_logs,
        },
    ]
}

pub fn inspect_installation_summary(install_dir: &Path) -> CoreResult<InstallationSummary> {
    let dir = validate_install_dir_lexical(install_dir)?;
    let managed = dir.join(MARKER_FILE).is_file();
    let mf = if managed { load_state_manifest(&dir) } else { None };
    let sel = UninstallSelection::default();
    let cats = categories_for(&dir, &sel);
    let prog_count = program_paths(&dir).len() as u64;
    Ok(InstallationSummary {
        install_dir: dir,
        is_managed_install: managed,
        version: mf.map(|m| m.version),
        program_files: prog_count,
        protected_data_sizes: cats,
    })
}

pub fn build_uninstall_plan(install_dir: &Path, selection: &UninstallSelection) -> CoreResult<Vec<UninstallCategoryPlan>> {
    selection.validate().map_err(CoreError::security)?; // Server-side DELETE enforcement BEFORE touching anything.
    let dir = validate_install_dir_lexical(install_dir)?;
    if !dir.join(MARKER_FILE).is_file() {
        return Err(CoreError::security("目标目录没有 Video Analyzer 安装标记，拒绝执行卸载（防误删任意文件夹）"));
    }
    Ok(categories_for(&dir, selection))
}

/// Recursively remove contents WITHOUT following symlinks or NTFS junctions/reparse points.
fn safe_remove_tree_no_follow(path: &Path, expected_root: &Path) -> Result<(), String> {
    let canon_parent = path.parent().and_then(|p| p.canonicalize().ok()).ok_or_else(|| format!("无法规范化父目录: {}", path.display()))?;
    let canon_root = expected_root.canonicalize().map_err(|e| e.to_string())?;
    if !canon_parent.starts_with(&canon_root) && canon_parent != canon_root {
        return Err(format!("路径超出安装根目录保护边界: {}", path.display()));
    }

    let meta = match std::fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(format!("读取元数据失败 {}: {e}", path.display())),
    };
    if is_reparse_or_symlink(&meta) {
        // Remove the link itself only, NEVER traverse into its target.
        return if meta.is_dir() { std::fs::remove_dir(path).map_err(|e| e.to_string()) }
        else { std::fs::remove_file(path).map_err(|e| e.to_string()) };
    }
    if meta.is_file() { return std::fs::remove_file(path).map_err(|e| e.to_string()); }
    if meta.is_dir() {
        for entry in std::fs::read_dir(path).map_err(|e| e.to_string())? {
            let child = entry.map_err(|e| e.to_string())?.path();
            safe_remove_tree_no_follow(&child, expected_root)?;
        }
        return std::fs::remove_dir(path).map_err(|e| e.to_string());
    }
    Ok(())
}

fn clean_empty_subdirs(root: &Path) {
    if let Ok(rd) = std::fs::read_dir(root) {
        for e in rd.flatten() {
            let p = e.path();
            if let Ok(meta) = std::fs::symlink_metadata(&p) {
                if meta.is_dir() && !is_reparse_or_symlink(&meta) {
                    clean_empty_subdirs(&p);
                    let _ = std::fs::remove_dir(&p); // Only removes if completely empty.
                }
            }
        }
    }
}

pub fn execute_uninstall(
    install_dir: &Path,
    selection: &UninstallSelection,
    allow_shortcut_integration: bool,
    progress: Arc<dyn Fn(UninstallProgress) + Send + Sync>,
) -> CoreResult<UninstallReport> {
    // 1. Full plan & DELETE confirmation validation happens BEFORE deleting a single byte.
    let plan = build_uninstall_plan(install_dir, selection)?;
    let dir = validate_install_dir_lexical(install_dir)?;

    let self_exe_canon = std::env::current_exe().ok().and_then(|p| p.canonicalize().ok());
    let is_self_running = |p: &Path| -> bool {
        self_exe_canon.as_ref().and_then(|s| p.canonicalize().ok().map(|pc| pc == *s)).unwrap_or(false)
    };

    // 2. Preflight lock check on program binaries: running main exe -> abort cleanly BEFORE deleting anything.
    // Exception: the maintenance helper itself when running from <install_dir> — it is deleted by the post-exit helper.
    progress(UninstallProgress { stage: "closing_program".into(), label: "正在关闭程序".into(), percent: 5.0, message: "检查 Video Analyzer 是否仍在运行并验证文件可写…".into() });
    for cat in &plan {
        if cat.id == "program" {
            for p in &cat.paths {
                if is_self_running(p) { continue; }
                if p.extension().and_then(|s| s.to_str()).map(|e| e.eq_ignore_ascii_case("exe")).unwrap_or(false) && p.exists() {
                    match std::fs::OpenOptions::new().write(true).open(p) {
                        Ok(f) => drop(f),
                        Err(e) => {
                            return Err(CoreError::task(format!("检测到主程序文件被占用（请先退出 Video Analyzer），未删除任何文件：{} ({e})", p.display())));
                        }
                    }
                }
            }
        }
    }

    let mut removed = Vec::new();
    let mut preserved = Vec::new();
    let mut errors = Vec::new();
    let mut notes = Vec::new();

    // 3. Remove ONLY manifest-known program files (never user personal files dropped into install root).
    progress(UninstallProgress { stage: "removing_program_files".into(), label: "正在移除程序文件".into(), percent: 15.0, message: "正在移除受管程序文件".into() });
    let mut program_failed = false;
    for p in program_paths(&dir) {
        if is_self_running(&p) {
            notes.push(format!("维护程序自身文件将在退出后由独立清理助手移除: {}", p.display()));
            continue;
        }
        if p.exists() {
            match safe_remove_tree_no_follow(&p, &dir) {
                Ok(()) => {}
                Err(e) => { program_failed = true; errors.push(e); }
            }
        }
    }
    if !program_failed { removed.push("主程序文件".into()); }
    clean_empty_subdirs(&dir);

    // 4. Shortcuts & HKCU registration (only if explicit integration enabled).
    progress(UninstallProgress { stage: "cleaning_shortcuts".into(), label: "正在清理快捷方式".into(), percent: 55.0, message: "处理快捷方式与卸载登记".into() });
    if selection.remove_shortcuts {
        if allow_shortcut_integration {
            let hkcu = HkcuSystemIntegration;
            match hkcu.remove_shortcuts(&dir) {
                Ok(n) => { removed.push(format!("快捷方式（{n} 个）")); }
                Err(e) => errors.push(format!("清理快捷方式失败: {}", e.message)),
            }
            if !program_failed {
                match hkcu.unregister_uninstall() {
                    Ok(()) => { notes.push("已移除 HKCU 卸载登记".into()); }
                    Err(e) => errors.push(format!("移除 HKCU 卸载登记失败: {}", e.message)),
                }
            }
        } else {
            notes.push("沙箱模式：用户勾选了清理快捷方式，但未启用系统集成适配器，真实快捷方式与注册表未被触碰".into());
        }
    } else {
        preserved.push("桌面与开始菜单快捷方式".into());
    }

    // 5. Protected user data categories (non-overlapping fixed AppPaths locations).
    progress(UninstallProgress { stage: "processing_user_data".into(), label: "正在处理用户数据".into(), percent: 70.0, message: "按用户勾选处理受保护数据类别".into() });
    for cat in plan.iter().filter(|c| c.is_protected) {
        if cat.remove {
            let mut ok_all = true;
            for p in &cat.paths {
                if p.exists() {
                    if let Err(e) = safe_remove_tree_no_follow(p, &dir) {
                        ok_all = false;
                        errors.push(format!("{} 删除失败: {e}", p.display()));
                    }
                }
            }
            if ok_all { removed.push(cat.label.clone()); }
        } else {
            if cat.paths.iter().any(|p| p.exists()) { preserved.push(cat.label.clone()); }
        }
    }

    // Only remove install root if COMPLETELY EMPTY (preserves unrecognized user files and preserved data).
    clean_empty_subdirs(&dir);
    let _ = std::fs::remove_dir(&dir);
    let remaining: Vec<String> = if dir.exists() {
        std::fs::read_dir(&dir).map(|rd| rd.flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect()).unwrap_or_default()
    } else { Vec::new() };

    progress(UninstallProgress { stage: "completed".into(), label: "卸载完成".into(), percent: 100.0, message: if errors.is_empty() { "卸载流程完成".into() } else { format!("卸载已执行，{} 项需注意", errors.len()) } });

    Ok(UninstallReport { removed, preserved, errors, notes, install_dir_remaining_items: remaining })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::install::execute::install_from_zip;
    use crate::install::payload::pack_payload_zip;
    use crate::install::types::InstallOptions;
    use tokio_util::sync::CancellationToken;

    fn setup_install(base: &Path) -> PathBuf {
        let src = base.join("src");
        std::fs::create_dir_all(src.join("resources")).unwrap();
        std::fs::write(src.join("VideoAnalyzer.exe"), b"program-exe-bytes").unwrap();
        std::fs::write(src.join("VERSION.txt"), b"0.1.0").unwrap();
        std::fs::write(src.join("resources").join("app.js"), b"bundle").unwrap();
        let zip = base.join("p.zip");
        let (sha, _) = pack_payload_zip(&src, &zip).unwrap();
        let target = base.join("installed").join("VideoAnalyzer");
        install_from_zip(
            &zip, &sha, None, None, true,
            &InstallOptions { install_dir: target.clone(), allow_registry_and_shortcuts: false, create_desktop_shortcut: false, create_start_shortcut: false },
            Arc::new(|_| {}), CancellationToken::new(),
        ).unwrap();

        // Populate protected data + a personal file in install root.
        std::fs::create_dir_all(target.join("data").join("ffmpeg").join("bin")).unwrap();
        std::fs::write(target.join("data").join("ffmpeg").join("bin").join("ffmpeg.exe"), b"ff-bin").unwrap();
        std::fs::create_dir_all(target.join("data").join("fonts")).unwrap();
        std::fs::write(target.join("data").join("fonts").join("f.ttf"), b"font").unwrap();
        std::fs::write(target.join("data").join("settings.json"), b"settings").unwrap();
        std::fs::create_dir_all(target.join("data").join("records")).unwrap();
        std::fs::write(target.join("data").join("records").join("rec.json"), b"record").unwrap();
        std::fs::create_dir_all(target.join("data").join("exports")).unwrap();
        std::fs::write(target.join("data").join("exports").join("export.csv"), b"col\n1\n").unwrap();
        std::fs::write(target.join("my-personal-notes.txt"), b"user put this here by hand").unwrap();
        target
    }

    #[test]
    fn default_uninstall_preserves_all_user_data_and_non_manifest_files() {
        let base = std::env::temp_dir().join(format!("va-un-test-{}", crate::util::unique_stamp()));
        let target = setup_install(&base);
        let sel = UninstallSelection::default();
        assert_eq!(sel.remove_ffmpeg, false);
        assert_eq!(sel.remove_settings, false);
        assert_eq!(sel.remove_records, false);

        let r = execute_uninstall(&target, &sel, false, Arc::new(|_| {})).unwrap();
        assert!(r.errors.is_empty(), "errors: {:?}", r.errors);
        assert!(!target.join("VideoAnalyzer.exe").exists());
        assert!(target.join("data").join("settings.json").exists(), "settings must be preserved");
        assert!(target.join("data").join("ffmpeg").join("bin").join("ffmpeg.exe").exists(), "FFmpeg preserved");
        assert!(target.join("data").join("records").join("rec.json").exists(), "analysis records preserved");
        assert!(target.join("data").join("exports").join("export.csv").exists(), "exports preserved by default");
        assert!(target.join("my-personal-notes.txt").exists(), "unrecognized personal file must NOT be deleted");
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn protected_delete_requires_server_side_delete_before_removing_program() {
        let base = std::env::temp_dir().join(format!("va-un-gate-{}", crate::util::unique_stamp()));
        let target = setup_install(&base);
        let mut sel = UninstallSelection::default();
        sel.remove_settings = true;
        sel.confirm_text = "delete".into(); // lowercase wrong

        let r = execute_uninstall(&target, &sel, false, Arc::new(|_| {}));
        assert!(r.is_err(), "backend must reject non-exact DELETE before removing program files");
        assert!(target.join("VideoAnalyzer.exe").exists(), "not even main program may be deleted when confirmation invalid");
        assert!(target.join("data").join("settings.json").exists());

        sel.confirm_text = "DELETE".into();
        sel.remove_ffmpeg = true;
        sel.remove_logs = true; // empty/nonexistent ok
        let r2 = execute_uninstall(&target, &sel, false, Arc::new(|_| {})).unwrap();
        assert!(r2.errors.is_empty());
        assert!(!target.join("data").join("settings.json").exists(), "settings removed after explicit DELETE");
        assert!(!target.join("data").join("ffmpeg").exists(), "FFmpeg removed after explicit DELETE");
        assert!(target.join("data").join("records").join("rec.json").exists(), "unselected records preserved");
        assert!(target.join("data").join("exports").join("export.csv").exists(), "unselected exports preserved");

        // Separate category selection on a FRESH install fixture (previous target was already uninstalled & marker removed):
        // delete records ONLY, keep exported CSV files.
        let base2 = std::env::temp_dir().join(format!("va-un-rec-{}", crate::util::unique_stamp()));
        let target2 = setup_install(&base2);
        let mut sel_records_only = UninstallSelection::default();
        sel_records_only.remove_records = true;
        sel_records_only.confirm_text = "DELETE".into();
        let r3 = execute_uninstall(&target2, &sel_records_only, false, Arc::new(|_| {})).unwrap();
        assert!(r3.errors.is_empty());
        assert!(!target2.join("data").join("records").join("rec.json").exists(), "selected records removed");
        assert!(target2.join("data").join("exports").join("export.csv").exists(), "unselected exports STILL preserved");
        std::fs::remove_dir_all(&base2).ok();
        assert!(target.join("my-personal-notes.txt").exists(), "unlisted personal file still preserved");
        std::fs::remove_dir_all(&base).ok();
    }
}
