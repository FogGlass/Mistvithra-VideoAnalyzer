use serde::Serialize;
use tauri::AppHandle;
use va_core::paths::AppPaths;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathsInfo {
    pub data_dir: String,
    pub settings_file: String,
    pub exports_dir: String,
    pub ffmpeg_dir: String,
    pub font_library_dir: String,
    pub exe_dir: String,
}

#[tauri::command]
pub fn get_paths_info(state: tauri::State<'_, AppPaths>) -> PathsInfo {
    let paths: &AppPaths = state.inner();
    PathsInfo {
        data_dir: paths.root.to_string_lossy().to_string(),
        settings_file: paths.settings_file().to_string_lossy().to_string(),
        exports_dir: paths.exports_dir().to_string_lossy().to_string(),
        ffmpeg_dir: paths.ffmpeg_root().to_string_lossy().to_string(),
        font_library_dir: paths.font_library_dir().to_string_lossy().to_string(),
        exe_dir: std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_string_lossy().to_string())).unwrap_or_default(),
    }
}

#[tauri::command]
pub fn exit_application(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
pub fn frontend_ready_marker() -> &'static str {
    "tauri-ready"
}

/// Launch the standalone VideoAnalyzer-Maintenance.exe GUI (shared Design Tokens) in install/update/repair/uninstall mode.
#[tauri::command]
pub fn open_maintenance_tool(
    state: tauri::State<'_, AppPaths>,
    mode: String,
    payload_zip: Option<String>,
    payload_sha256: Option<String>,
) -> va_core::CoreResult<bool> {
    use va_core::{CoreError, CoreResult};
    if !["install", "update", "repair", "uninstall"].contains(&mode.as_str()) {
        return Err(CoreError::invalid("未知维护模式"));
    }
    let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .ok_or_else(|| CoreError::task("无法确定主程序所在目录"))?;
    let maint_exe = exe_dir.join("VideoAnalyzer-Maintenance.exe");
    if !maint_exe.is_file() {
        return Err(CoreError::new("MAINT_MISSING", format!("未找到维护程序：{}。请确认 VideoAnalyzer-Maintenance.exe 与主程序位于同一目录。", maint_exe.display())));
    }
    let data_root = state.root.clone();
    let install_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf())).unwrap_or_else(|| data_root.clone());
    let mut cmd = std::process::Command::new(&maint_exe);
    cmd.arg("--mode").arg(&mode)
        .arg("--install-dir").arg(&install_dir)
        .arg("--data-dir").arg(&data_root)
        .current_dir(&exe_dir);
    if let Some(pz) = payload_zip.filter(|s| !s.trim().is_empty()) {
        cmd.arg("--payload").arg(pz);
    }
    if let Some(sh) = payload_sha256.filter(|s| !s.trim().is_empty()) {
        cmd.arg("--sha256").arg(sh);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.spawn().map_err(|e| CoreError::task(format!("启动维护程序失败: {e}")))?;
    let _ : CoreResult<()> = Ok(());
    Ok(true)
}

pub fn extract_cli_data_dir() -> Option<std::path::PathBuf> {
    let args: Vec<String> = std::env::args().collect();
    let mut it = args.iter();
    while let Some(a) = it.next() {
        if a == "--data-dir" {
            return it.next().map(std::path::PathBuf::from);
        }
    }
    None
}
