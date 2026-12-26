use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ManifestFile {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PayloadManifest {
    pub version: String,
    pub created_at_unix: u64,
    pub files: Vec<ManifestFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallOptions {
    pub install_dir: PathBuf,
    /// Hard safety gate: false during E-drive sandbox tests. Only an explicit end-user confirmed
    /// maintenance flow may pass true (HKCU-only registration and per-user shortcuts).
    pub allow_registry_and_shortcuts: bool,
    pub create_desktop_shortcut: bool,
    pub create_start_shortcut: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallProgress {
    pub stage: String,
    pub percent: Option<f64>,
    pub message: String,
    pub files_done: u64,
    pub files_total: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallReport {
    pub install_dir: PathBuf,
    pub version: String,
    pub files_installed: u64,
    pub shortcuts_created: u64,
    pub registry_registered: bool,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallSelection {
    pub remove_shortcuts: bool,
    pub remove_ffmpeg: bool,
    pub remove_settings: bool,
    pub remove_records: bool,
    #[serde(default)]
    pub remove_exports: bool,
    pub remove_cache: bool,
    pub remove_logs: bool,
    #[serde(default)]
    pub confirm_text: String,
}

impl Default for UninstallSelection {
    fn default() -> Self {
        Self {
            remove_shortcuts: true,
            remove_ffmpeg: false,
            remove_settings: false,
            remove_records: false,
            remove_exports: false,
            remove_cache: false,
            remove_logs: false,
            confirm_text: String::new(),
        }
    }
}

impl UninstallSelection {
    pub fn needs_delete_confirmation(&self) -> bool {
        self.remove_ffmpeg || self.remove_settings || self.remove_records || self.remove_exports || self.remove_cache || self.remove_logs
    }
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.needs_delete_confirmation() && self.confirm_text.trim() != "DELETE" {
            return Err("删除受保护数据（FFmpeg、用户配置、分析记录、缓存或日志）必须在后端再次输入 DELETE 确认");
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallCategoryPlan {
    pub id: String,
    pub label: String,
    pub paths: Vec<PathBuf>,
    pub bytes: u64,
    pub is_protected: bool,
    pub remove: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallProgress {
    pub stage: String,
    pub label: String,
    pub percent: f64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallReport {
    pub removed: Vec<String>,
    pub preserved: Vec<String>,
    pub errors: Vec<String>,
    pub notes: Vec<String>,
    pub install_dir_remaining_items: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallationSummary {
    pub install_dir: PathBuf,
    pub is_managed_install: bool,
    pub version: Option<String>,
    pub program_files: u64,
    pub protected_data_sizes: Vec<UninstallCategoryPlan>,
}
