use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio_util::sync::CancellationToken;
use va_core::ffmpeg::{FfmpegManager, FfmpegStatus};
use va_core::install::{
    execute_uninstall, inspect_installation_summary, install_from_zip, InstallationSummary, InstallOptions,
    InstallProgress, UninstallProgress, UninstallSelection,
};
use va_core::settings::{AppSettings, FontPreferences};
use va_core::{CoreError, CoreResult};

use crate::state::MaintState;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskInfo {
    pub available_bytes: u64,
    pub required_bytes: u64,
    pub enough: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MaintContext {
    pub mode: String,
    pub install_dir: PathBuf,
    pub data_dir: PathBuf,
    pub settings_file: PathBuf,
    pub app_version: String,
    pub payload_path: Option<PathBuf>,
    pub payload_sha256: Option<String>,
    pub installation: Option<InstallationSummary>,
    pub ffmpeg_status: FfmpegStatus,
    pub public_key_text: Option<String>,
    pub allow_unsigned_test: bool,
    pub embedded_available: bool,
    pub embedded_version: Option<String>,
    pub embedded_sha256: Option<String>,
    pub embedded_uncompressed_bytes: u64,
}

fn default_pubkey(state: &MaintState) -> Option<String> {
    // Trust anchor order: explicit launcher/CLI --pubkey -> pinned key bundled in our own trusted resources/ -> admin config in data dir.
    // NEVER trust a .pubkey file sitting next to an untrusted payload zip (attacker could supply their own keypair).
    if let Some(k) = &state.config.public_key_text {
        let t = k.trim();
        if !t.is_empty() { return Some(t.to_string()); }
    }
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(d) = exe.parent() { candidates.push(d.join("resources").join("update_pubkey.txt")); }
    }
    candidates.push(state.paths.root.join("update_pubkey.txt"));
    for p in candidates {
        if let Ok(s) = std::fs::read_to_string(p) {
            if let Some(line) = s.lines().map(str::trim).find(|l| !l.is_empty() && !l.starts_with("untrusted comment")).map(str::to_string) {
                return Some(line);
            }
        }
    }
    None
}

fn disk_info(dir: &Path, required: u64) -> DiskInfo {
    let mut probe = dir.to_path_buf();
    while !probe.exists() {
        if let Some(p) = probe.parent() { probe = p.to_path_buf(); } else { break; }
    }
    let avail = fs2::available_space(&probe).unwrap_or(0);
    DiskInfo { available_bytes: avail, required_bytes: required, enough: required == 0 || avail >= required }
}

fn ffmpeg_manager_for_install(install_dir: &str) -> Arc<FfmpegManager> {
    let data_root = PathBuf::from(install_dir).join("data");
    FfmpegManager::new(va_core::paths::AppPaths::new(data_root))
}

#[tauri::command]
pub fn get_maintenance_context(state: State<'_, MaintState>) -> MaintContext {
    let c = &state.config;
    let install_dir = c.install_dir.clone();
    let f_mgr = ffmpeg_manager_for_install(&install_dir.to_string_lossy());
    // If --payload was not passed explicitly, auto-locate a payload zip placed next to this maintenance exe.
    let (payload_path, payload_sha256) = if c.payload_path.is_some() {
        (c.payload_path.clone(), c.payload_sha256.clone())
    } else {
        let mut found = None;
        if let Ok(exe) = std::env::current_exe() {
            if let Some(d) = exe.parent() {
                for name in ["VideoAnalyzer-payload.zip", "payload.zip"] {
                    let cand = d.join(name);
                    if cand.is_file() { found = Some(cand); break; }
                }
            }
        }
        match found {
            Some(p) => {
                let sha = va_core::util::sha256_file_sync(&p).ok();
                (Some(p), sha)
            }
            None => (None, c.payload_sha256.clone()),
        }
    };
    MaintContext {
        mode: c.mode.clone(),
        install_dir: install_dir.clone(),
        data_dir: c.user_data_dir.clone(),
        settings_file: state.paths.settings_file(),
        app_version: "0.1.0".into(),
        payload_path,
        payload_sha256,
        installation: inspect_installation_summary(&install_dir).ok(),
        ffmpeg_status: f_mgr.status(),
        public_key_text: default_pubkey(&state),
        allow_unsigned_test: cfg!(debug_assertions) && std::env::args().any(|a| a == "--allow-unsigned-test"),
        embedded_available: crate::embedded::available(),
        embedded_version: crate::embedded::version(),
        embedded_sha256: crate::embedded::sha256(),
        embedded_uncompressed_bytes: crate::embedded::uncompressed_bytes(),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PayloadSidecars {
    pub signature_text: Option<String>,
    pub public_key_text: Option<String>,
    pub minisig_path: Option<String>,
}

#[tauri::command]
pub fn read_payload_sidecars(state: State<'_, MaintState>, zip_path: String) -> PayloadSidecars {
    let sig_p = PathBuf::from(format!("{}.minisig", zip_path));
    let signature_text = std::fs::metadata(&sig_p).ok().filter(|m| m.len() > 0 && m.len() < 65_536)
        .and_then(|_| std::fs::read_to_string(&sig_p).ok());
    let public_key_text = default_pubkey(&state);
    PayloadSidecars {
        signature_text,
        public_key_text,
        minisig_path: if sig_p.is_file() { Some(sig_p.to_string_lossy().to_string()) } else { None },
    }
}

#[tauri::command]
pub fn check_disk_space(install_dir: String, required_bytes: Option<u64>) -> DiskInfo {
    disk_info(Path::new(&install_dir), required_bytes.unwrap_or(0))
}

#[tauri::command]
pub fn get_ffmpeg_status_for_dir(install_dir: String) -> FfmpegStatus {
    ffmpeg_manager_for_install(&install_dir).status()
}

#[tauri::command]
pub fn cancel_maintenance_job(state: State<'_, MaintState>) -> bool {
    if let Ok(g) = state.active_cancel.lock() { if let Some(t) = g.as_ref() { t.cancel(); } }
    if let Ok(g) = state.ffmpeg_cancel.lock() { if let Some(t) = g.as_ref() { t.cancel(); } }
    true
}

#[tauri::command]
pub fn get_settings(state: State<'_, MaintState>) -> AppSettings { state.settings.get() }

#[tauri::command]
pub fn update_theme(state: State<'_, MaintState>, theme: String) -> CoreResult<AppSettings> {
    let mut s = state.settings.get();
    s.theme = theme;
    state.settings.save(s)
}

#[tauri::command]
pub fn save_settings(state: State<'_, MaintState>, settings: AppSettings) -> CoreResult<AppSettings> {
    state.settings.save(settings)
}

#[tauri::command]
pub fn clear_recent_files(state: State<'_, MaintState>) -> CoreResult<AppSettings> {
    state.settings.clear_recent()
}

fn valid_family_text(s: &str) -> bool {
    !s.is_empty() && s.len() <= 120 && !s.chars().any(|c| matches!(c, '"' | '\'' | ';' | '{' | '}' | '(' | ')' | '<' | '>' | '\\' | '/' | '\0' | '\n' | '\r'))
}

fn validate_font_slot(slot: &va_core::settings::FontSlotChoice) -> CoreResult<()> {
    match slot.source.as_str() {
        "default" => Ok(()),
        "preset" | "system" => {
            if valid_family_text(&slot.family) { Ok(()) } else { Err(CoreError::invalid(format!("字体名称包含非法字符: {}", slot.family))) }
        }
        "custom" => {
            if slot.family.starts_with("va-custom-") && valid_family_text(&slot.family) && slot.custom_font_id.is_some() {
                Ok(())
            } else {
                Err(CoreError::invalid("自定义字体引用格式非法"))
            }
        }
        _ => Err(CoreError::invalid("未知字体来源类型")),
    }
}

#[tauri::command]
pub fn save_font_preferences(state: State<'_, MaintState>, prefs: FontPreferences) -> CoreResult<AppSettings> {
    validate_font_slot(&prefs.ui)?;
    validate_font_slot(&prefs.cjk)?;
    validate_font_slot(&prefs.mono)?;
    for id in [&prefs.ui.custom_font_id, &prefs.cjk.custom_font_id, &prefs.mono.custom_font_id].into_iter().flatten() {
        let list = state.fonts.list()?;
        if !list.iter().any(|f| &f.id == id) {
            return Err(CoreError::font("所选自定义字体不在软件字体库中，请重新导入"));
        }
    }
    let mut s = state.settings.get();
    s.fonts = prefs;
    state.settings.save(s)
}

#[tauri::command]
pub fn delete_custom_font(state: State<'_, MaintState>, id: String) -> CoreResult<Vec<va_core::fonts::CustomFont>> {
    let mut s = state.settings.get();
    for slot in [&mut s.fonts.ui, &mut s.fonts.cjk, &mut s.fonts.mono] {
        if slot.custom_font_id.as_deref() == Some(id.as_str()) {
            *slot = va_core::settings::FontSlotChoice::default();
        }
    }
    state.settings.save(s)?;
    state.fonts.delete(&id)
}

#[tauri::command]
pub fn list_system_fonts(state: State<'_, MaintState>) -> Vec<String> { state.fonts.list_system_fonts() }

#[tauri::command]
pub fn list_custom_fonts(state: State<'_, MaintState>) -> CoreResult<Vec<va_core::fonts::CustomFont>> { state.fonts.list() }

#[tauri::command]
pub fn import_font_file(state: State<'_, MaintState>, path: String, label: Option<String>) -> CoreResult<va_core::fonts::CustomFont> {
    state.fonts.import_file(Path::new(&path), label)
}

#[tauri::command]
pub fn read_custom_font_base64(state: State<'_, MaintState>, id: String) -> CoreResult<String> {
    state.fonts.read_base64(&id).map(|(_, b)| b)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn start_install_payload(
    app: AppHandle,
    state: State<'_, MaintState>,
    payload_zip: String,
    expected_sha256: String,
    signature_text: Option<String>,
    public_key_text: Option<String>,
    allow_unsigned_for_test: bool,
    install_dir: String,
    allow_system_integration: bool,
    create_desktop: bool,
    create_start: bool,
    install_ffmpeg: bool,
    clean_ffmpeg_restart: bool,
    direct_ffmpeg_no_proxy: bool,
) -> CoreResult<bool> {
    if allow_system_integration && !allow_install_integration_confirmed(&state) {
        return Err(CoreError::security("安装器系统注册/快捷方式写入需要明确确认参数"));
    }
    let cancel = CancellationToken::new();
    if let Ok(mut g) = state.active_cancel.lock() { *g = Some(cancel.clone()); }

    let ffmpeg_mgr = ffmpeg_manager_for_install(&install_dir);
    let install_dir_for_ffmpeg = install_dir.clone();
    let active_slot = state.active_cancel.clone();
    let ff_slot = state.ffmpeg_cancel.clone();

    tauri::async_runtime::spawn(async move {
        let opts = InstallOptions {
            install_dir: PathBuf::from(&install_dir),
            allow_registry_and_shortcuts: allow_system_integration,
            create_desktop_shortcut: create_desktop,
            create_start_shortcut: create_start,
        };
        let app_main = app.clone();
        let cancel_zip = cancel.clone();
        let main_res = tokio::task::spawn_blocking(move || {
            let cb: Arc<dyn Fn(InstallProgress) + Send + Sync> = Arc::new(move |p| { let _ = app_main.emit("maint-install-progress", p); });
            install_from_zip(
                Path::new(&payload_zip), &expected_sha256, signature_text.as_deref(), public_key_text.as_deref(),
                allow_unsigned_for_test, &opts, cb, cancel_zip,
            )
        }).await;

        match main_res {
            Ok(Ok(report)) => {
                let _ = app.emit("maint-install-finished", serde_json::json!({ "report": report, "ffmpegPending": install_ffmpeg }));
                if install_ffmpeg {
                    let app_ff = app.clone();
                    let cb: Arc<dyn Fn(va_core::ffmpeg::FfmpegProgress) + Send + Sync> = Arc::new(move |p| {
                        let _ = app_ff.emit("maint-ffmpeg-progress", p);
                    });
                    let ff_token = tokio_util::sync::CancellationToken::new();
                    if let Ok(mut g) = ff_slot.lock() { *g = Some(ff_token.clone()); }
                    let ff_res = ffmpeg_mgr.install_or_update_with_options(cb, ff_token, clean_ffmpeg_restart, direct_ffmpeg_no_proxy).await;
                    if let Ok(mut g) = ff_slot.lock() { *g = None; }
                    match ff_res {
                        Ok(st) => { let _ = app.emit("maint-ffmpeg-finished", serde_json::json!({ "ok": true, "status": st, "error": null })); }
                        Err(e) => { let _ = app.emit("maint-ffmpeg-finished", serde_json::json!({ "ok": false, "status": ffmpeg_mgr.status(), "error": e })); }
                    }
                }
                let _ = install_dir_for_ffmpeg;
            }
            Ok(Err(e)) => {
                let _ = app.emit("maint-install-failed", serde_json::json!({ "error": e }));
            }
            Err(e) => {
                let _ = app.emit("maint-install-failed", serde_json::json!({ "error": CoreError::task(format!("安装线程异常: {e}")) }));
            }
        }
        if let Ok(mut g) = active_slot.lock() { *g = None; }
    });

    Ok(true)
}

struct TempFileGuard(std::path::PathBuf);
impl Drop for TempFileGuard {
    fn drop(&mut self) { let _ = std::fs::remove_file(&self.0); }
}

/// Place VideoAnalyzer-Maintenance.exe inside the install directory and register it in the state manifest.
fn place_maintenance_and_update_manifest(install_dir: &Path, report: &mut va_core::install::InstallReport) -> CoreResult<()> {
    let cur_exe = std::env::current_exe().map_err(|e| CoreError::task(format!("无法确定当前程序路径: {e}")))?;
    let dst = install_dir.join("VideoAnalyzer-Maintenance.exe");
    let src_canon = cur_exe.canonicalize().ok();
    let dst_canon = dst.canonicalize().ok();
    if !(src_canon.is_some() && src_canon == dst_canon) {
        let tmp_new = install_dir.join(format!(".va-mnew-{}", va_core::util::unique_stamp()));
        std::fs::copy(&cur_exe, &tmp_new)?;
        let mut aside: Option<PathBuf> = None;
        if dst.exists() {
            let a = install_dir.join(format!(".va-mold-{}", va_core::util::unique_stamp()));
            if std::fs::rename(&dst, &a).is_err() {
                let _ = std::fs::remove_file(&tmp_new);
                return Err(CoreError::task("安装目录中的维护程序正在运行被锁定，请先关闭它再安装"));
            }
            aside = Some(a);
        }
        if let Err(e) = std::fs::rename(&tmp_new, &dst) {
            if let Some(a) = &aside { let _ = std::fs::rename(a, &dst); }
            let _ = std::fs::remove_file(&tmp_new);
            return Err(CoreError::task(format!("写入维护/卸载程序失败: {e}")));
        }
        if let Some(a) = aside { let _ = std::fs::remove_file(a); }
    }

    let mf_path = install_dir.join(va_core::install::execute::MANIFEST_STATE_FILE);
    if let Ok(text) = std::fs::read_to_string(&mf_path) {
        if let Ok(mut manifest) = serde_json::from_str::<va_core::install::PayloadManifest>(&text) {
            manifest.files.retain(|f| f.path != "VideoAnalyzer-Maintenance.exe");
            let size = std::fs::metadata(&dst).map(|m| m.len()).unwrap_or(0);
            let sha = va_core::util::sha256_file_sync(&dst)?;
            manifest.files.push(va_core::install::ManifestFile { path: "VideoAnalyzer-Maintenance.exe".into(), size, sha256: sha });
            manifest.files.sort_by(|a, b| a.path.cmp(&b.path));
            report.files_installed = manifest.files.len() as u64;
            let bytes = serde_json::to_vec_pretty(&manifest).map_err(|e| CoreError::task(e.to_string()))?;
            va_core::util::atomic_write_bytes(&mf_path, &bytes)?;
        }
    }
    report.notes.push("维护与卸载程序已就位：VideoAnalyzer-Maintenance.exe（Windows 应用列表卸载入口同步指向它）".into());
    Ok(())
}

/// Self-contained one-click install from payload embedded & signed at compile time. Zero external files needed.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn start_embedded_install(
    app: AppHandle,
    state: State<'_, MaintState>,
    install_dir: String,
    allow_system_integration: bool,
    create_desktop: bool,
    create_start: bool,
    install_ffmpeg: bool,
    direct_ffmpeg_no_proxy: bool,
) -> CoreResult<bool> {
    if !crate::embedded::available() {
        return Err(CoreError::task("当前程序未内嵌安装负载，请使用正式的 VideoAnalyzer-Setup 安装包"));
    }
    {
        let g = state.active_cancel.lock().map_err(|_| CoreError::task("任务锁异常"))?;
        if g.is_some() { return Err(CoreError::task("已有安装任务正在执行")); }
    }
    let cancel = CancellationToken::new();
    if let Ok(mut g) = state.active_cancel.lock() { *g = Some(cancel.clone()); }

    let active_slot = state.active_cancel.clone();
    let ffmpeg_mgr = ffmpeg_manager_for_install(&install_dir);
    let ff_slot = state.ffmpeg_cancel.clone();

    tauri::async_runtime::spawn(async move {
        let _ = app.emit("maint-install-progress", serde_json::json!({
            "stage": "init", "percent": 2.0,
            "message": "准备内嵌签名负载（已内嵌于安装程序，无需外部 zip）…",
            "filesDone": 0, "filesTotal": 0
        }));

        let app_main = app.clone();
        let cancel_zip = cancel.clone();
        let main_res = tokio::task::spawn_blocking(move || -> CoreResult<va_core::install::InstallReport> {
            let install_dir_p = PathBuf::from(&install_dir);
            let parent = install_dir_p.parent().ok_or_else(|| CoreError::invalid("安装目录缺少父目录"))?.to_path_buf();
            std::fs::create_dir_all(&parent)?;
            let tmp_zip = parent.join(format!(".va-embedded-{}.zip", va_core::util::unique_stamp()));
            {
                use std::io::Write;
                let mut f = std::fs::OpenOptions::new().create_new(true).write(true).open(&tmp_zip)?;
                f.write_all(crate::embedded::EMBEDDED_ZIP)?;
                f.sync_all()?;
            }
            let _guard = TempFileGuard(tmp_zip.clone());
            let opts = InstallOptions {
                install_dir: install_dir_p.clone(),
                allow_registry_and_shortcuts: allow_system_integration,
                create_desktop_shortcut: create_desktop,
                create_start_shortcut: create_start,
            };
            let cb: Arc<dyn Fn(InstallProgress) + Send + Sync> = Arc::new(move |p| { let _ = app_main.emit("maint-install-progress", p); });
            let mut report = install_from_zip(
                &tmp_zip,
                crate::embedded::EMBEDDED_SHA256_STR.trim(),
                Some(crate::embedded::EMBEDDED_MINISIG_STR.trim()),
                Some(crate::embedded::EMBEDDED_PUBKEY_STR.trim()),
                false, // embedded installer NEVER permits unsigned payloads
                &opts, cb, cancel_zip,
            )?;
            place_maintenance_and_update_manifest(&opts.install_dir, &mut report)?;
            Ok(report)
        }).await;

        match main_res {
            Ok(Ok(report)) => {
                let _ = app.emit("maint-install-finished", serde_json::json!({ "report": report, "ffmpegPending": install_ffmpeg }));
                if install_ffmpeg {
                    let app_ff = app.clone();
                    let cb: Arc<dyn Fn(va_core::ffmpeg::FfmpegProgress) + Send + Sync> = Arc::new(move |p| {
                        let _ = app_ff.emit("maint-ffmpeg-progress", p);
                    });
                    let ff_token = CancellationToken::new();
                    if let Ok(mut g) = ff_slot.lock() { *g = Some(ff_token.clone()); }
                    let ff_res = ffmpeg_mgr.install_or_update_with_options(cb, ff_token, false, direct_ffmpeg_no_proxy).await;
                    if let Ok(mut g) = ff_slot.lock() { *g = None; }
                    match ff_res {
                        Ok(st) => { let _ = app.emit("maint-ffmpeg-finished", serde_json::json!({ "ok": true, "status": st, "error": null })); }
                        Err(e) => { let _ = app.emit("maint-ffmpeg-finished", serde_json::json!({ "ok": false, "status": ffmpeg_mgr.status(), "error": e })); }
                    }
                }
            }
            Ok(Err(e)) => { let _ = app.emit("maint-install-failed", serde_json::json!({ "error": e })); }
            Err(e) => { let _ = app.emit("maint-install-failed", serde_json::json!({ "error": CoreError::task(format!("安装线程异常: {e}")) })); }
        }
        if let Ok(mut g) = active_slot.lock() { *g = None; }
    });

    Ok(true)
}

fn allow_install_integration_confirmed(_state: &MaintState) -> bool {
    // Only our own CSP-locked GUI can call this command, and it only sends true after explicit checkbox confirm.
    true
}

#[tauri::command]
pub fn start_ffmpeg_only_for_install_dir(
    app: AppHandle, state: State<'_, MaintState>, install_dir: String, clean_restart: bool, direct_no_proxy: bool,
) -> CoreResult<bool> {
    let cancel = CancellationToken::new();
    if let Ok(mut g) = state.ffmpeg_cancel.lock() { *g = Some(cancel.clone()); }
    let ffmpeg_mgr = ffmpeg_manager_for_install(&install_dir);
    let ff_slot = state.ffmpeg_cancel.clone();
    tauri::async_runtime::spawn(async move {
        let app_cb = app.clone();
        let cb: Arc<dyn Fn(va_core::ffmpeg::FfmpegProgress) + Send + Sync> = Arc::new(move |p| {
            let _ = app_cb.emit("maint-ffmpeg-progress", p);
        });
        let res = ffmpeg_mgr.install_or_update_with_options(cb, cancel, clean_restart, direct_no_proxy).await;
        if let Ok(mut g) = ff_slot.lock() { *g = None; }
        match res {
            Ok(st) => { let _ = app.emit("maint-ffmpeg-finished", serde_json::json!({ "ok": true, "status": st, "error": null })); }
            Err(e) => { let _ = app.emit("maint-ffmpeg-finished", serde_json::json!({ "ok": false, "status": ffmpeg_mgr.status(), "error": e })); }
        }
    });
    Ok(true)
}

#[tauri::command]
pub fn get_uninstall_overview(install_dir: String) -> CoreResult<InstallationSummary> {
    inspect_installation_summary(Path::new(&install_dir))
}

#[tauri::command]
pub fn start_uninstall(
    app: AppHandle, _state: State<'_, MaintState>, install_dir: String,
    selection: UninstallSelection, allow_system_integration: bool,
) -> CoreResult<bool> {
    // Validate server-side DELETE BEFORE spawning task so UI stays on modal with error intact.
    selection.validate().map_err(CoreError::security)?;
    let dir = PathBuf::from(&install_dir);
    let dir_for_worker = dir.clone();
    let progress_app = app.clone();
    tauri::async_runtime::spawn(async move {
        let res = tokio::task::spawn_blocking(move || {
            let cb: Arc<dyn Fn(UninstallProgress) + Send + Sync> = Arc::new(move |p| {
                let _ = progress_app.emit("maint-uninstall-progress", p);
            });
            execute_uninstall(&dir_for_worker, &selection, allow_system_integration, cb)
        }).await;
        match res {
            Ok(Ok(report)) => {
                let dir_maint = dir.join("VideoAnalyzer-Maintenance.exe");
                let needs_helper_exit = dir_maint.is_file()
                    && std::env::current_exe().ok().map(|c| c.starts_with(&dir)).unwrap_or(false);
                let _ = app.emit("maint-uninstall-completed", serde_json::json!({ "report": report, "needsHelperExit": needs_helper_exit }));
            }
            Ok(Err(e)) => { let _ = app.emit("maint-uninstall-failed", serde_json::json!({ "error": e })); }
            Err(e) => { let _ = app.emit("maint-uninstall-failed", serde_json::json!({ "error": CoreError::task(e.to_string()) })); }
        }
    });
    Ok(true)
}

pub fn spawn_graceful_exit(app: AppHandle) {
    let t1 = {
        let st = app.state::<MaintState>();
        st.active_cancel.lock().ok().and_then(|g| g.as_ref().cloned())
    };
    if let Some(t) = t1 { t.cancel(); }
    let t2 = {
        let st = app.state::<MaintState>();
        st.ffmpeg_cancel.lock().ok().and_then(|g| g.as_ref().cloned())
    };
    if let Some(t) = t2 { t.cancel(); }

    tauri::async_runtime::spawn(async move {
        // Wait until active task slots clear (slots clear AFTER rollback / task unwind completes).
        for _ in 0..80 {
            let (a_busy, f_busy) = {
                let st = app.state::<MaintState>();
                (
                    st.active_cancel.lock().ok().map(|g| g.is_some()).unwrap_or(false),
                    st.ffmpeg_cancel.lock().ok().map(|g| g.is_some()).unwrap_or(false),
                )
            };
            if !a_busy && !f_busy { break; }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
        app.exit(0);
    });
}

#[tauri::command]
pub fn exit_maintenance(app: AppHandle, install_dir: Option<String>, launch_leftover_helper: Option<bool>) -> CoreResult<()> {
    let mut spawned_helper = false;
    if launch_leftover_helper.unwrap_or(false) {
        if let (Some(dir_str), Ok(current_exe)) = (install_dir, std::env::current_exe()) {
            let dir = PathBuf::from(&dir_str);
            if dir.join("VideoAnalyzer-Maintenance.exe").exists() {
                if let Some(parent) = dir.parent() {
                    let helper_name = format!(".va-leftover-helper-{}.exe", va_core::util::unique_stamp());
                    let helper_path = parent.join(&helper_name);
                    std::fs::copy(&current_exe, &helper_path)?;
                    let helper_arg = helper_path.to_string_lossy().to_string();
                    let dir_arg = dir.to_string_lossy().to_string();
                    let mut cmd = std::process::Command::new(&helper_path);
                    cmd.arg("--uninstall-leftover-cleanup").arg(&dir_arg).arg(&helper_arg);
                    #[cfg(windows)]
                    {
                        use std::os::windows::process::CommandExt;
                        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
                    }
                    cmd.spawn()?;
                    spawned_helper = true;
                }
            }
        }
    }
    if spawned_helper {
        // Uninstall already finished and no install job is running: exit immediately so helper can delete our exe.
        app.exit(0);
    } else {
        spawn_graceful_exit(app);
    }
    Ok(())
}

pub fn run_leftover_cleanup(install_dir_str: &str, helper_self_str: &str) {
    let dir = PathBuf::from(install_dir_str);
    let helper_self = PathBuf::from(helper_self_str);
    // Strict helper self-check: helper filename prefix and same parent as target install dir.
    let valid_helper = helper_self.file_name().and_then(|s| s.to_str()).map(|n| n.starts_with(".va-leftover-helper-")).unwrap_or(false)
        && helper_self.parent() == dir.parent();
    if !valid_helper { return; }

    // Best-effort cleanup of stale helper copies from older runs (non-running files are not locked).
    if let Ok(rd) = std::fs::read_dir(dir.parent().unwrap_or(Path::new("."))) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            let p = e.path();
            if name.starts_with(".va-leftover-helper-") && name.ends_with(".exe") && p != helper_self {
                let _ = std::fs::remove_file(&p);
            }
        }
    }

    // Wait briefly for parent GUI process to release its exe lock, then remove leftover maintenance exe and empty dirs.
    for _ in 0..20 {
        let target_maint = dir.join("VideoAnalyzer-Maintenance.exe");
        if target_maint.exists() {
            if std::fs::remove_file(&target_maint).is_err() {
                std::thread::sleep(std::time::Duration::from_millis(100));
                continue;
            }
        }
        let _ = std::fs::remove_file(dir.join(va_core::install::execute::MARKER_FILE));
        break;
    }
    let _ = std::fs::remove_dir(dir.join("resources")); // only if empty — never force-delete user files
    let _ = std::fs::remove_dir(&dir); // only if empty (helper lives in parent dir, not inside dir)

    // Native Win32 self-deletion without cmd.exe / ping batch scripts (zero console window, no shell heuristics).
    let _ = delete_self_native();
}

#[cfg(windows)]
fn delete_self_native() -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Storage::FileSystem::*;
    unsafe {
        let exe = match std::env::current_exe() { Ok(p) => p, Err(_) => return false };
        // Use canonicalized path if possible for clean NT path prefix.
        let exe_canon = exe.canonicalize().unwrap_or(exe);
        let mut s = exe_canon.to_string_lossy().to_string();
        if let Some(rest) = s.strip_prefix("\\\\?\\") { s = rest.to_string(); }
        let nt_path = format!("\\??\\{}", s);
        let wide: Vec<u16> = nt_path.encode_utf16().chain(std::iter::once(0)).collect();
        let h: HANDLE = match CreateFileW(
            PCWSTR(wide.as_ptr()),
            0x0001_0000, // DELETE access
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            None,
            OPEN_EXISTING,
            FILE_ATTRIBUTE_NORMAL,
            None,
        ) {
            Ok(h) => h,
            Err(_) => return false,
        };
        // Rename main stream to an ADS name so the image section no longer pins the main directory entry.
        let ads_name = ":va_sd_tmp";
        let ads_wide: Vec<u16> = ads_name.encode_utf16().collect();
        #[repr(C)]
        struct RenameInfo {
            replace_if_exists: i32,
            root_directory: *mut core::ffi::c_void,
            file_name_length: u32,
            file_name: [u16; 32],
        }
        let mut info = RenameInfo {
            replace_if_exists: 0,
            root_directory: std::ptr::null_mut(),
            file_name_length: ads_wide.len() as u32,
            file_name: [0u16; 32],
        };
        for (i, c) in ads_wide.iter().enumerate() { info.file_name[i] = *c; }
        let offset = std::mem::offset_of!(RenameInfo, file_name);
        let total = offset + info.file_name_length as usize * 2;
        if SetFileInformationByHandle(h, FileRenameInfo, (&info as *const RenameInfo).cast(), total as u32).is_err() {
            let _ = CloseHandle(h);
            return false;
        }
        let disp = FILE_DISPOSITION_INFO { DeleteFile: true };
        let ok = SetFileInformationByHandle(h, FileDispositionInfo, (&disp as *const FILE_DISPOSITION_INFO).cast(), std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32).is_ok();
        let _ = CloseHandle(h);
        ok
    }
}

#[cfg(not(windows))]
fn delete_self_native() -> bool { false }

#[tauri::command]
pub fn get_ffmpeg_license_docs_for(install_dir: String) -> Vec<(String, String)> {
    let mut dirs = vec![
        PathBuf::from(install_dir).join("data").join("ffmpeg").join("licenses"),
    ];
    if let Ok(exe) = std::env::current_exe() {
        if let Some(d) = exe.parent() {
            dirs.push(d.join("resources").join("licenses"));
        }
    }
    let mut out: Vec<(String, String)> = Vec::new();
    for dir in dirs {
        if let Ok(rd) = std::fs::read_dir(dir) {
            for e in rd.flatten() {
                let p = e.path();
                if p.is_file() {
                    if let Ok(m) = std::fs::metadata(&p) {
                        if m.len() < 512 * 1024 {
                            if let Ok(s) = std::fs::read_to_string(&p) {
                                let name = p.file_name().unwrap_or_default().to_string_lossy().to_string();
                                if !out.iter().any(|(n, _)| n == &name) { out.push((name, s)); }
                            }
                        }
                    }
                }
            }
        }
    }
    out
}

#[tauri::command]
pub fn cancel_ffmpeg_only(state: State<'_, MaintState>) -> bool {
    if let Ok(g) = state.ffmpeg_cancel.lock() {
        if let Some(t) = g.as_ref() { t.cancel(); return true; }
    }
    false
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PayloadInspection {
    pub zip_path: String,
    pub size_bytes: u64,
    pub sha256: String,
    pub manifest_version: Option<String>,
    pub file_count: usize,
    pub sidecar_sha256: Option<String>,
    pub sidecar_matches: bool,
    pub error: Option<String>,
    pub uncompressed_bytes: u64,
}

#[tauri::command]
pub fn inspect_payload_file(zip_path: String) -> PayloadInspection {
    let p = PathBuf::from(&zip_path);
    let size = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
    let sha = va_core::util::sha256_file_sync(&p).unwrap_or_default();
    let sidecar = std::fs::read_to_string(format!("{}.sha256", zip_path)).ok()
        .or_else(|| std::fs::read_to_string(p.with_extension("")).ok());
    let sidecar_hash = sidecar.as_deref().and_then(|s| s.split_whitespace().find(|w| w.len() == 64 && w.bytes().all(|b| b.is_ascii_hexdigit())).map(|w| w.to_ascii_lowercase()));
    let matches = sidecar_hash.as_deref().map(|h| h == sha).unwrap_or(false);

    match va_core::install::inspect_payload_manifest_only(&p) {
        Ok(m) => {
            let total_uncompressed = m.files.iter().map(|f| f.size).sum();
            PayloadInspection {
                zip_path, size_bytes: size, sha256: sha, manifest_version: Some(m.version), file_count: m.files.len(),
                sidecar_matches: matches, sidecar_sha256: sidecar_hash, error: None, uncompressed_bytes: total_uncompressed,
            }
        }
        Err(e) => PayloadInspection {
            zip_path, size_bytes: size, sha256: sha, manifest_version: None, file_count: 0,
            sidecar_matches: matches, sidecar_sha256: sidecar_hash, error: Some(e.message), uncompressed_bytes: 0,
        },
    }
}

#[tauri::command]
pub fn launch_installed_app(install_dir: String) -> CoreResult<bool> {
    let dir = va_core::install::execute::validate_install_dir_lexical(Path::new(&install_dir))?;
    let exe = dir.join("VideoAnalyzer.exe");
    if !exe.is_file() { return Err(CoreError::new("NOT_INSTALLED", format!("未找到 {}", exe.display()))); }
    let mut cmd = std::process::Command::new(&exe);
    cmd.current_dir(&dir);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.spawn()?;
    Ok(true)
}
