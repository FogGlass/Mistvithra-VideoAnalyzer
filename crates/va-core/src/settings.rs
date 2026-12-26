use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Arc, RwLock};

use crate::error::{CoreError, CoreResult};
use crate::util::atomic_write_bytes;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FontSlotChoice {
    /// "default" (token default) | "preset" | "system" | "custom" (family is `va-custom-<id>` alias).
    pub source: String,
    pub family: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_font_id: Option<String>,
}

impl Default for FontSlotChoice {
    fn default() -> Self {
        Self { source: "default".to_string(), family: String::new(), custom_font_id: None }
    }
}

impl FontSlotChoice {
    pub fn named(source: &str, family: &str) -> Self {
        Self { source: source.to_string(), family: family.to_string(), custom_font_id: None }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FontPreferences {
    /// Primary UI Latin/interface font (empty = token default Segoe UI Variable stack).
    pub ui: FontSlotChoice,
    /// CJK fallback appended after primary font so Latin fonts never render Chinese with tofu.
    pub cjk: FontSlotChoice,
    /// Data / numeric / path font (empty = token default Cascadia Mono stack).
    pub mono: FontSlotChoice,
}

impl Default for FontPreferences {
    fn default() -> Self {
        Self { ui: FontSlotChoice::default(), cjk: FontSlotChoice::default(), mono: FontSlotChoice::default() }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub theme: String,
    pub fonts: FontPreferences,
    pub recent_files: Vec<String>,
    pub bucket_width_sec: f64,
    pub show_area_fill: bool,
    pub y_log_scale: bool,
    pub preferred_video_stream: Option<usize>,
    pub preferred_audio_stream: Option<usize>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "dark".to_string(),
            fonts: FontPreferences::default(),
            recent_files: Vec::new(),
            bucket_width_sec: 1.0,
            show_area_fill: false,
            y_log_scale: false,
            preferred_video_stream: None,
            preferred_audio_stream: None,
        }
    }
}

pub struct SettingsStore {
    path: PathBuf,
    inner: Arc<RwLock<AppSettings>>,
}

impl SettingsStore {
    pub fn load(path: impl Into<PathBuf>) -> CoreResult<Self> {
        let path = path.into();
        let settings = if path.exists() {
            let text = std::fs::read_to_string(&path)?;
            serde_json::from_str::<AppSettings>(&text).unwrap_or_else(|_| AppSettings::default())
        } else {
            AppSettings::default()
        };
        Ok(Self { path, inner: Arc::new(RwLock::new(settings)) })
    }

    pub fn get(&self) -> AppSettings {
        self.inner.read().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn save(&self, mut next: AppSettings) -> CoreResult<AppSettings> {
        if !["dark", "light", "system"].contains(&next.theme.as_str()) {
            return Err(CoreError::invalid("主题只能是 dark、light 或 system"));
        }
        if !next.bucket_width_sec.is_finite() || next.bucket_width_sec <= 0.0 {
            next.bucket_width_sec = 1.0;
        }
        next.recent_files.truncate(12);
        next.recent_files.dedup();
        let text = serde_json::to_vec_pretty(&next)?;
        atomic_write_bytes(&self.path, &text)?;
        if let Ok(mut guard) = self.inner.write() {
            *guard = next.clone();
        }
        Ok(next)
    }

    pub fn record_recent(&self, file_path: &str) -> CoreResult<AppSettings> {
        let mut s = self.get();
        s.recent_files.retain(|p| p != file_path);
        s.recent_files.insert(0, file_path.to_string());
        s.recent_files.truncate(12);
        self.save(s)
    }

    pub fn clear_recent(&self) -> CoreResult<AppSettings> {
        let mut s = self.get();
        s.recent_files.clear();
        self.save(s)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_persist_atomically_and_defaults_safe() {
        let dir = std::env::temp_dir().join(format!("va-settings-test-{}", crate::util::unique_stamp()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("settings.json");
        let store = SettingsStore::load(&file).unwrap();
        assert_eq!(store.get().theme, "dark");
        assert_eq!(store.get().fonts, FontPreferences::default());

        let mut s = store.get();
        s.fonts.ui = FontSlotChoice::named("system", "Consolas");
        s.fonts.cjk = FontSlotChoice::named("preset", "Microsoft YaHei UI");
        store.save(s).unwrap();

        let reloaded = SettingsStore::load(&file).unwrap();
        assert_eq!(reloaded.get().fonts.ui.family, "Consolas");
        assert_eq!(reloaded.get().fonts.cjk.family, "Microsoft YaHei UI");
        std::fs::remove_dir_all(&dir).ok();
    }
}
