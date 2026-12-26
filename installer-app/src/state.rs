use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use tokio_util::sync::CancellationToken;
use va_core::fonts::FontManager;
use va_core::paths::AppPaths;
use va_core::settings::SettingsStore;

#[derive(Debug, Clone)]
pub struct MaintConfig {
    pub mode: String,
    pub install_dir: PathBuf,
    pub user_data_dir: PathBuf,
    pub payload_path: Option<PathBuf>,
    pub payload_sha256: Option<String>,
    pub public_key_text: Option<String>,
}

pub struct MaintState {
    pub paths: AppPaths,
    pub settings: Arc<SettingsStore>,
    pub fonts: Arc<FontManager>,
    pub config: MaintConfig,
    pub active_cancel: Arc<Mutex<Option<CancellationToken>>>,
    pub ffmpeg_cancel: Arc<Mutex<Option<CancellationToken>>>,
}

pub fn parse_maint_config() -> MaintConfig {
    let args: Vec<String> = std::env::args().collect();
    let mut mode = "install".to_string();
    let mut install_dir: Option<PathBuf> = None;
    let mut data_dir: Option<PathBuf> = None;
    let mut payload_path = None;
    let mut payload_sha256 = None;
    let mut public_key_text = None;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--mode" if i + 1 < args.len() => { mode = args[i + 1].clone(); i += 1; }
            "--uninstall" => { mode = "uninstall".into(); }
            "--install-dir" if i + 1 < args.len() => { install_dir = Some(PathBuf::from(&args[i + 1])); i += 1; }
            "--data-dir" if i + 1 < args.len() => { data_dir = Some(PathBuf::from(&args[i + 1])); i += 1; }
            "--payload" if i + 1 < args.len() => { payload_path = Some(PathBuf::from(&args[i + 1])); i += 1; }
            "--sha256" if i + 1 < args.len() => { payload_sha256 = Some(args[i + 1].clone()); i += 1; }
            "--pubkey" if i + 1 < args.len() => { public_key_text = Some(args[i + 1].clone()); i += 1; }
            _ => {}
        }
        i += 1;
    }

    if !["install", "update", "repair", "uninstall"].contains(&mode.as_str()) { mode = "install".into(); }
    let default_install = install_dir.clone().or_else(|| {
        std::env::var("LOCALAPPDATA").ok().map(|local| PathBuf::from(local).join("Programs").join("VideoAnalyzer"))
    }).unwrap_or_else(|| {
        std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")).join("VideoAnalyzer")
    });
    let install_dir = install_dir.unwrap_or(default_install);
    let user_data_dir = data_dir.unwrap_or_else(|| install_dir.join("data"));
    MaintConfig { mode, install_dir, user_data_dir, payload_path, payload_sha256, public_key_text }
}
