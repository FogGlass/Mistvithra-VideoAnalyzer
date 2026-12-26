mod commands;
mod state;

use std::sync::Arc;
use tauri::Manager;
use va_core::ffmpeg::FfmpegManager;
use va_core::fonts::FontManager;
use va_core::paths::AppPaths;
use va_core::settings::SettingsStore;

use state::{AppState, JobRegistry};

pub fn run() {
    let cli_data_dir = commands::system::extract_cli_data_dir();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf()));
            // Remove hot-swap rename-aside binary left by an earlier version once its old process has exited.
            if let Some(dir) = exe_dir.as_deref() {
                let prev = dir.join("VideoAnalyzer.prev-running.exe");
                if prev.is_file() { let _ = std::fs::remove_file(&prev); }
            }
            let paths = AppPaths::resolve(exe_dir.as_deref(), cli_data_dir.clone());
            paths.ensure().map_err(|e| Box::<dyn std::error::Error>::from(e))?;
            let settings = Arc::new(SettingsStore::load(paths.settings_file()).map_err(|e| Box::<dyn std::error::Error>::from(e))?);
            let fonts = FontManager::new(paths.clone());
            let ffmpeg = FfmpegManager::new(paths.clone());
            app.manage(paths.clone());
            app.manage(AppState {
                paths,
                settings,
                fonts,
                ffmpeg,
                jobs: Arc::new(JobRegistry::new()),
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                let state: tauri::State<'_, AppState> = window.state();
                state.jobs.cancel_all();
                state.ffmpeg.cancel_active();
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::fonts_settings::get_settings,
            commands::fonts_settings::save_settings,
            commands::fonts_settings::update_theme,
            commands::fonts_settings::clear_recent_files,
            commands::fonts_settings::list_system_fonts,
            commands::fonts_settings::list_custom_fonts,
            commands::fonts_settings::import_font_file,
            commands::fonts_settings::read_custom_font_base64,
            commands::fonts_settings::delete_custom_font,
            commands::fonts_settings::save_font_preferences,
            commands::ffmpeg::get_ffmpeg_status,
            commands::ffmpeg::ffmpeg_is_running,
            commands::ffmpeg::start_ffmpeg_download,
            commands::ffmpeg::cancel_ffmpeg_download,
            commands::ffmpeg::read_ffmpeg_license_docs,
            commands::analysis::start_analysis,
            commands::analysis::cancel_analysis,
            commands::analysis::get_session_summary,
            commands::analysis::list_cached_sessions,
            commands::analysis::get_view_buckets,
            commands::analysis::get_interval_stats,
            commands::analysis::get_peaks,
            commands::analysis::start_frame_scan,
            commands::analysis::cancel_frame_scan,
            commands::analysis::get_frame_result,
            commands::analysis::export_analysis,
            commands::system::get_paths_info,
            commands::system::open_maintenance_tool,
            commands::system::exit_application,
            commands::system::frontend_ready_marker,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Video Analyzer");
}
