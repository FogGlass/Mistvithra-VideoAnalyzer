use tauri::State;
use va_core::fonts::CustomFont;
use va_core::settings::{AppSettings, FontPreferences, FontSlotChoice};
use va_core::CoreResult;

use crate::state::AppState;

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> AppSettings {
    state.settings.get()
}

#[tauri::command]
pub fn save_settings(state: State<'_, AppState>, settings: AppSettings) -> CoreResult<AppSettings> {
    state.settings.save(settings)
}

#[tauri::command]
pub fn update_theme(state: State<'_, AppState>, theme: String) -> CoreResult<AppSettings> {
    let mut s = state.settings.get();
    s.theme = theme;
    state.settings.save(s)
}

#[tauri::command]
pub fn clear_recent_files(state: State<'_, AppState>) -> CoreResult<AppSettings> {
    state.settings.clear_recent()
}

fn valid_family_text(s: &str) -> bool {
    !s.is_empty() && s.len() <= 120 && !s.chars().any(|c| matches!(c, '"' | '\'' | ';' | '{' | '}' | '(' | ')' | '<' | '>' | '\\' | '/' | '\0' | '\n' | '\r'))
}

fn validate_slot(slot: &FontSlotChoice) -> CoreResult<()> {
    match slot.source.as_str() {
        "default" => Ok(()),
        "preset" | "system" => {
            if valid_family_text(&slot.family) { Ok(()) } else { Err(va_core::CoreError::invalid(format!("字体名称包含非法字符: {}", slot.family))) }
        }
        "custom" => {
            if slot.family.starts_with("va-custom-") && valid_family_text(&slot.family) && slot.custom_font_id.is_some() {
                Ok(())
            } else {
                Err(va_core::CoreError::invalid("自定义字体引用格式非法"))
            }
        }
        _ => Err(va_core::CoreError::invalid("未知字体来源类型")),
    }
}

#[tauri::command]
pub fn save_font_preferences(state: State<'_, AppState>, prefs: FontPreferences) -> CoreResult<AppSettings> {
    validate_slot(&prefs.ui)?;
    validate_slot(&prefs.cjk)?;
    validate_slot(&prefs.mono)?;
    for id in [&prefs.ui.custom_font_id, &prefs.cjk.custom_font_id, &prefs.mono.custom_font_id] {
        if let Some(custom_id) = id {
            let list = state.fonts.list()?;
            if !list.iter().any(|f| &f.id == custom_id) {
                return Err(va_core::CoreError::font("所选自定义字体不在软件字体库中，请重新导入"));
            }
        }
    }
    let mut s = state.settings.get();
    s.fonts = prefs;
    state.settings.save(s)
}

#[tauri::command]
pub fn list_system_fonts(state: State<'_, AppState>) -> Vec<String> {
    state.fonts.list_system_fonts()
}

#[tauri::command]
pub fn list_custom_fonts(state: State<'_, AppState>) -> CoreResult<Vec<CustomFont>> {
    state.fonts.list()
}

#[tauri::command]
pub fn import_font_file(state: State<'_, AppState>, path: String, label: Option<String>) -> CoreResult<CustomFont> {
    state.fonts.import_file(std::path::Path::new(&path), label)
}

#[tauri::command]
pub fn read_custom_font_base64(state: State<'_, AppState>, id: String) -> CoreResult<String> {
    state.fonts.read_base64(&id).map(|(_, b64)| b64)
}

#[tauri::command]
pub fn delete_custom_font(state: State<'_, AppState>, id: String) -> CoreResult<Vec<CustomFont>> {
    // If a deleted custom font is referenced in current settings, clear that slot back to default first.
    let mut s = state.settings.get();
    for slot in [&mut s.fonts.ui, &mut s.fonts.cjk, &mut s.fonts.mono] {
        if slot.custom_font_id.as_deref() == Some(id.as_str()) {
            *slot = FontSlotChoice::default();
        }
    }
    state.settings.save(s)?;
    state.fonts.delete(&id)
}
