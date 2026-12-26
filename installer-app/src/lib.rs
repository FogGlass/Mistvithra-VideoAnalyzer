mod commands;
mod embedded;
mod state;

use std::sync::{Arc, Mutex};
use tauri::Manager;
use va_core::fonts::FontManager;
use va_core::paths::AppPaths;
use va_core::settings::SettingsStore;

use state::{parse_maint_config, MaintState};

pub fn run() {
    // Headless post-exit cleanup helper runs BEFORE Tauri/WebView starts (no GUI, no WebView caches).
    let raw_args: Vec<String> = std::env::args().collect();
    if let Some(pos) = raw_args.iter().position(|a| a == "--uninstall-leftover-cleanup") {
        if raw_args.len() >= pos + 3 {
            commands::run_leftover_cleanup(&raw_args[pos + 1], &raw_args[pos + 2]);
        }
        return;
    }

    let config = parse_maint_config();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let paths = AppPaths::new(config.user_data_dir.clone());
            // Do NOT pre-create data/ directories inside a fresh install target on startup.
            // Directories are created lazily on first actual settings/font/FFmpeg write so install target stays clean.
            let settings = Arc::new(SettingsStore::load(paths.settings_file()).map_err(|e| Box::<dyn std::error::Error>::from(e))?);
            let fonts = FontManager::new(paths.clone());
            app.manage(MaintState {
                paths,
                settings,
                fonts,
                config: config.clone(),
                active_cancel: Arc::new(Mutex::new(None)),
                ffmpeg_cancel: Arc::new(Mutex::new(None)),
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                commands::spawn_graceful_exit(window.app_handle().clone());
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_maintenance_context,
            commands::check_disk_space,
            commands::get_ffmpeg_status_for_dir,
            commands::cancel_maintenance_job,
            commands::get_settings,
            commands::save_settings,
            commands::clear_recent_files,
            commands::update_theme,
            commands::save_font_preferences,
            commands::delete_custom_font,
            commands::list_system_fonts,
            commands::list_custom_fonts,
            commands::import_font_file,
            commands::read_custom_font_base64,
            commands::start_install_payload,
            commands::start_embedded_install,
            commands::start_ffmpeg_only_for_install_dir,
            commands::cancel_ffmpeg_only,
            commands::inspect_payload_file,
            commands::read_payload_sidecars,
            commands::launch_installed_app,
            commands::get_uninstall_overview,
            commands::start_uninstall,
            commands::exit_maintenance,
            commands::get_ffmpeg_license_docs_for,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Video Analyzer Maintenance");
}
