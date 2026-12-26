use std::sync::Arc;

use tauri::{AppHandle, Emitter, State};
use va_core::ffmpeg::FfmpegStatus;
use va_core::CoreResult;
use tokio_util::sync::CancellationToken;

use crate::state::AppState;

#[tauri::command]
pub fn get_ffmpeg_status(state: State<'_, AppState>) -> FfmpegStatus {
    state.ffmpeg.status()
}

#[tauri::command]
pub fn ffmpeg_is_running(state: State<'_, AppState>) -> bool {
    state.ffmpeg.is_running()
}

#[tauri::command]
pub fn start_ffmpeg_download(
    app: AppHandle, state: State<'_, AppState>,
    clean_restart: Option<bool>, direct_no_proxy: Option<bool>,
) -> CoreResult<bool> {
    if state.ffmpeg.is_running() {
        return Err(va_core::CoreError::task("FFmpeg 下载任务已在进行中"));
    }
    let mgr = state.ffmpeg.clone();
    let clean = clean_restart.unwrap_or(false);
    let direct = direct_no_proxy.unwrap_or(false);
    let cancel = CancellationToken::new();
    let app_for_cb = app.clone();
    tauri::async_runtime::spawn(async move {
        let cb: Arc<dyn Fn(va_core::ffmpeg::FfmpegProgress) + Send + Sync> = Arc::new(move |p| {
            let _ = app_for_cb.emit("ffmpeg-progress", p);
        });
        let _ = mgr.install_or_update_with_options(cb, cancel, clean, direct).await;
    });
    Ok(true)
}

#[tauri::command]
pub fn cancel_ffmpeg_download(state: State<'_, AppState>) -> bool {
    state.ffmpeg.cancel_active()
}

#[tauri::command]
pub fn read_ffmpeg_license_docs(state: State<'_, AppState>) -> CoreResult<Vec<(String, String)>> {
    let dir = state.paths.ffmpeg_root().join("licenses");
    let mut out = Vec::new();
    if dir.is_dir() {
        for e in std::fs::read_dir(dir)?.flatten() {
            let p = e.path();
            if p.is_file() {
                if let Ok(m) = std::fs::metadata(&p) {
                    if m.len() <= 512 * 1024 {
                        if let Ok(s) = std::fs::read_to_string(&p) {
                            out.push((p.file_name().unwrap_or_default().to_string_lossy().to_string(), s));
                        }
                    }
                }
            }
        }
    }
    // Bundle our compliance notice from installed <exe_dir>/resources/licenses, cwd/resources/licenses, or workspace root.
    let mut roots: Vec<std::path::PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(d) = exe.parent() { roots.push(d.to_path_buf()); }
    }
    if let Ok(cwd) = std::env::current_dir() { roots.push(cwd); }
    for r in roots {
        for cand in [
            r.join("resources").join("licenses").join("FFMPEG-GPL-NOTICE.txt"),
            r.join("resources").join("THIRD_PARTY_NOTICES.txt"),
            r.join("THIRD_PARTY_NOTICES.txt"),
        ] {
            if cand.is_file() {
                if let Ok(s) = std::fs::read_to_string(&cand) {
                    let label = cand.file_name().unwrap_or_default().to_string_lossy().to_string();
                    if !out.iter().any(|(n, _)| n == &label) { out.push((label, s)); }
                }
            }
        }
    }
    Ok(out)
}
