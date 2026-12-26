use serde::Serialize;
use std::path::{Path, PathBuf};

use crate::error::CoreResult;

/// All runtime writes (settings, imported font library, FFmpeg runtime, exports, logs)
/// resolve under one explicit app-owned data root. Nothing hardcodes C: or system PATH.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPaths {
    pub root: PathBuf,
}

impl AppPaths {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    /// Resolution order: explicit override -> VA_DATA_DIR env -> <exe_dir>/data (portable, per-user writable).
    pub fn resolve(exe_dir: Option<&Path>, override_dir: Option<PathBuf>) -> Self {
        if let Some(p) = override_dir {
            return Self::new(p);
        }
        if let Ok(env_dir) = std::env::var("VA_DATA_DIR") {
            if !env_dir.trim().is_empty() {
                return Self::new(env_dir);
            }
        }
        if let Some(exe) = exe_dir {
            return Self::new(exe.join("data"));
        }
        Self::new(std::env::temp_dir().join("VideoAnalyzer-data"))
    }

    pub fn settings_file(&self) -> PathBuf { self.root.join("settings.json") }
    pub fn ffmpeg_root(&self) -> PathBuf { self.root.join("ffmpeg") }
    pub fn ffmpeg_bin_dir(&self) -> PathBuf { self.ffmpeg_root().join("bin") }
    pub fn ffmpeg_download_dir(&self) -> PathBuf { self.ffmpeg_root().join("downloads") }
    pub fn ffmpeg_staging_dir(&self) -> PathBuf { self.ffmpeg_root().join("staging") }
    pub fn ffmpeg_version_file(&self) -> PathBuf { self.ffmpeg_root().join("version.json") }
    pub fn font_library_dir(&self) -> PathBuf { self.root.join("fonts").join("library") }
    pub fn font_index_file(&self) -> PathBuf { self.font_library_dir().join("index.json") }
    pub fn exports_dir(&self) -> PathBuf { self.root.join("exports") }
    pub fn logs_dir(&self) -> PathBuf { self.root.join("logs") }

    pub fn ensure(&self) -> CoreResult<()> {
        for p in [
            self.root.clone(),
            self.ffmpeg_root(),
            self.ffmpeg_download_dir(),
            self.ffmpeg_staging_dir(),
            self.font_library_dir(),
            self.exports_dir(),
            self.logs_dir(),
        ] {
            std::fs::create_dir_all(p)?;
        }
        Ok(())
    }
}
