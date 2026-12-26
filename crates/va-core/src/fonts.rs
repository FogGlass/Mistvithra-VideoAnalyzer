use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use crate::error::{CoreError, CoreResult};
use crate::paths::AppPaths;
use crate::util::{atomic_write_bytes, base64_encode, now_unix_secs, sha256_hex};

pub const MAX_FONT_FILE_BYTES: u64 = 32 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum FontFormat {
    Ttf,
    Otf,
    Ttc,
    Woff,
    Woff2,
}

impl FontFormat {
    pub fn ext(&self) -> &'static str {
        match self {
            Self::Ttf => "ttf",
            Self::Otf => "otf",
            Self::Ttc => "ttc",
            Self::Woff => "woff",
            Self::Woff2 => "woff2",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CustomFont {
    pub id: String,
    /// CSS alias registered via FontFace, always `va-custom-<id>` (collision-safe, CSS-safe).
    pub css_family: String,
    /// Internal or user-provided display name for humans.
    pub family: String,
    pub file_name: String,
    pub ext: String,
    pub sha256: String,
    pub size_bytes: u64,
    pub imported_at_unix: u64,
}

pub struct FontInspection {
    pub format: FontFormat,
    pub detected_family: Option<String>,
    pub sha256: String,
}

fn read_u16_be(b: &[u8], off: usize) -> Option<u16> {
    b.get(off..off + 2).map(|s| u16::from_be_bytes([s[0], s[1]]))
}
fn read_u32_be(b: &[u8], off: usize) -> Option<u32> {
    b.get(off..off + 4).map(|s| u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
}

fn sanitize_font_label(raw: &str) -> Option<String> {
    let cleaned: String = raw.chars().filter(|c| !c.is_control() && *c != '\u{feff}').collect();
    let trimmed = cleaned.trim().trim_matches(|c| c == '"' || c == '\'').trim();
    if trimmed.is_empty() { return None; }
    let limited: String = trimmed.chars().take(100).collect();
    Some(limited)
}

/// Parse OpenType `name` table from an sfnt face located at `face_offset`.
pub fn parse_sfnt_family_name(bytes: &[u8], face_offset: usize) -> Option<String> {
    let num_tables = read_u16_be(bytes, face_offset + 4)? as usize;
    if num_tables == 0 || num_tables > 512 { return None; }
    let dir_end = face_offset.checked_add(12 + num_tables * 16)?;
    if dir_end > bytes.len() { return None; }

    let mut name_range: Option<(usize, usize)> = None;
    for i in 0..num_tables {
        let rec = face_offset + 12 + i * 16;
        if &bytes[rec..rec + 4] == b"name" {
            let off = read_u32_be(bytes, rec + 8)? as usize;
            let len = read_u32_be(bytes, rec + 12)? as usize;
            // sfnt table offsets in TTF/OTF are absolute file offsets (TTC shares file offsets).
            if off.checked_add(len)? <= bytes.len() && len >= 6 {
                name_range = Some((off, len));
                break;
            }
        }
    }
    let (off, len) = name_range?;
    let table = &bytes[off..off + len];
    let count = read_u16_be(table, 2)? as usize;
    let str_base = read_u16_be(table, 4)? as usize;
    if 6 + count * 12 > table.len() || str_base > table.len() { return None; }

    let mut candidates: Vec<(i32, String)> = Vec::new();
    for i in 0..count {
        let r = 6 + i * 12;
        let platform = read_u16_be(table, r)?;
        let encoding = read_u16_be(table, r + 2)?;
        let lang = read_u16_be(table, r + 4)?;
        let name_id = read_u16_be(table, r + 6)?;
        let str_len = read_u16_be(table, r + 8)? as usize;
        let str_off = read_u16_be(table, r + 10)? as usize;
        // Prefer typographic family (16) over legacy family (1).
        if name_id != 16 && name_id != 1 { continue; }
        let start = str_base + str_off;
        if start.checked_add(str_len)? > table.len() { continue; }
        let raw = &table[start..start + str_len];
        let decoded = if platform == 3 && (encoding == 1 || encoding == 10) {
            if str_len % 2 != 0 { continue; }
            let u16s: Vec<u16> = raw.chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
            String::from_utf16(&u16s).ok()
        } else if platform == 0 {
            let u16s: Vec<u16> = raw.chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
            String::from_utf16(&u16s).ok()
        } else if platform == 1 {
            Some(raw.iter().map(|b| if *b >= 0x20 && *b < 0x7f { *b as char } else { ' ' }).collect())
        } else {
            None
        };
        if let Some(text) = decoded.and_then(|t| sanitize_font_label(&t)) {
            let mut score = if name_id == 16 { 1000 } else { 0 };
            if platform == 3 { score += 100; }
            if lang == 0x0409 || lang == 0 { score += 20; }
            candidates.push((score, text));
        }
    }
    candidates.sort_by(|a, b| b.0.cmp(&a.0));
    candidates.into_iter().map(|(_, s)| s).next()
}

fn is_style_suffix(s: &str) -> bool {
    matches!(
        s,
        "Bold" | "Regular" | "Italic" | "Light" | "Medium" | "Semibold" | "SemiBold" | "DemiBold"
            | "Black" | "Heavy" | "Thin" | "Book" | "Roman" | "BoldItalic" | "Bold Italic" | "Light Italic"
    )
}

pub fn parse_registry_font_value(raw: &str) -> Vec<String> {
    let mut base = raw.trim();
    if let Some(open) = base.rfind('(') {
        if base.ends_with(')') && open > 0 {
            base = base[..open].trim();
        }
    }
    base.split('&')
        .filter_map(|part| {
            let mut name = part.trim();
            loop {
                if let Some((head, tail)) = name.rsplit_once(' ') {
                    if is_style_suffix(tail) && !head.trim().is_empty() {
                        name = head.trim();
                        continue;
                    }
                }
                break;
            }
            sanitize_font_label(name)
        })
        .filter(|s| s.chars().count() >= 2)
        .collect()
}

pub fn validate_and_inspect_font(bytes: &[u8], source_name: &str) -> CoreResult<FontInspection> {
    if bytes.len() < 44 {
        return Err(CoreError::font("字体文件过小（不足 44 字节），不是有效字体文件"));
    }
    if bytes.len() as u64 > MAX_FONT_FILE_BYTES {
        return Err(CoreError::font("字体文件超过 32 MB 上限"));
    }
    let ext_hint = Path::new(source_name).extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    let magic = &bytes[..4];

    let (format, detected) = match magic {
        b"\x00\x01\x00\x00" | b"true" => {
            let (family, _) = validate_sfnt_bounds(bytes, 0)?;
            (FontFormat::Ttf, family)
        }
        b"OTTO" => {
            let (family, _) = validate_sfnt_bounds(bytes, 0)?;
            (FontFormat::Otf, family)
        }
        b"ttcf" => {
            if bytes.len() < 16 { return Err(CoreError::font("TTC 字体头不完整")); }
            let num_fonts = read_u32_be(bytes, 8).unwrap_or(0);
            if num_fonts == 0 || num_fonts > 128 { return Err(CoreError::font("TTC 字体集合数量非法")); }
            let first_face_off = read_u32_be(bytes, 12).unwrap_or(0) as usize;
            let (family, _) = validate_sfnt_bounds(bytes, first_face_off)?;
            (FontFormat::Ttc, family)
        }
        b"wOFF" => {
            let declared_len = read_u32_be(bytes, 8).unwrap_or(0) as usize;
            let num_tables = read_u16_be(bytes, 12).unwrap_or(0) as usize;
            if declared_len != bytes.len() || num_tables == 0 || 44 + num_tables * 20 > bytes.len() {
                return Err(CoreError::font("WOFF 文件长度或表目录与实际文件不符"));
            }
            (FontFormat::Woff, None)
        }
        b"wOF2" => {
            let declared_len = read_u32_be(bytes, 8).unwrap_or(0) as usize;
            let num_tables = read_u16_be(bytes, 12).unwrap_or(0) as usize;
            if declared_len != bytes.len() || num_tables == 0 {
                return Err(CoreError::font("WOFF2 声明长度或表数量与实际文件不符"));
            }
            (FontFormat::Woff2, None)
        }
        _ => {
            return Err(CoreError::font(format!(
                "无法识别字体文件格式（扩展名 .{ext_hint}，魔数不匹配 TTF/OTF/TTC/WOFF/WOFF2），已拒绝导入"
            )))
        }
    };

    Ok(FontInspection { format, detected_family: detected, sha256: sha256_hex(bytes) })
}

fn validate_sfnt_bounds(bytes: &[u8], face_off: usize) -> CoreResult<(Option<String>, usize)> {
    let num_tables = read_u16_be(bytes, face_off + 4).ok_or_else(|| CoreError::font("sfnt 表目录越界"))? as usize;
    if num_tables == 0 || num_tables > 1024 { return Err(CoreError::font("字体表数量异常，疑似损坏文件")); }
    let dir_end = face_off.checked_add(12 + num_tables * 16).ok_or_else(|| CoreError::font("表目录长度溢出"))?;
    if dir_end > bytes.len() { return Err(CoreError::font("字体表目录超出文件末尾，文件不完整")); }
    let mut non_empty = 0usize;
    let mut has_head = false;
    for i in 0..num_tables {
        let rec = face_off + 12 + i * 16;
        let off = read_u32_be(bytes, rec + 8).unwrap() as usize;
        let len = read_u32_be(bytes, rec + 12).unwrap() as usize;
        if len == 0 { continue; }
        non_empty += 1;
        if &bytes[rec..rec + 4] == b"head" { has_head = true; }
        if off < dir_end || off.checked_add(len).map(|end| end > bytes.len()).unwrap_or(true) {
            return Err(CoreError::font("字体表偏移或长度与表目录重叠/超出文件，疑似损坏字体"));
        }
    }
    if non_empty < 2 || !has_head {
        return Err(CoreError::font("字体缺少 head 等必需表或有效表数量不足，拒绝导入"));
    }
    Ok((parse_sfnt_family_name(bytes, face_off), face_off))
}

pub struct FontManager {
    paths: AppPaths,
    lock: Mutex<()>,
}

impl FontManager {
    pub fn new(paths: AppPaths) -> Arc<Self> {
        Arc::new(Self { paths, lock: Mutex::new(()) })
    }

    fn read_index(&self) -> CoreResult<Vec<CustomFont>> {
        let p = self.paths.font_index_file();
        if !p.exists() { return Ok(Vec::new()); }
        let text = std::fs::read_to_string(p)?;
        Ok(serde_json::from_str(&text).unwrap_or_default())
    }

    fn write_index(&self, list: &[CustomFont]) -> CoreResult<()> {
        let bytes = serde_json::to_vec_pretty(list)?;
        atomic_write_bytes(&self.paths.font_index_file(), &bytes)
    }

    pub fn list(&self) -> CoreResult<Vec<CustomFont>> {
        let _g = self.lock.lock().unwrap();
        let mut list = self.read_index()?;
        list.retain(|f| is_valid_font_id(&f.id) && self.stored_path_for(f).map(|p| p.exists()).unwrap_or(false));
        Ok(list)
    }

    fn stored_path_for(&self, f: &CustomFont) -> CoreResult<PathBuf> {
        if !is_valid_font_id(&f.id) || !["ttf", "otf", "ttc", "woff", "woff2"].contains(&f.ext.as_str()) {
            return Err(CoreError::security("自定义字体 ID 或扩展名非法"));
        }
        Ok(self.paths.font_library_dir().join(format!("{}.{}", f.id, f.ext)))
    }

    pub fn import_file(&self, source: &Path, custom_label: Option<String>) -> CoreResult<CustomFont> {
        let meta = std::fs::metadata(source).map_err(|e| CoreError::font(format!("无法读取所选字体文件: {e}")))?;
        if !meta.is_file() { return Err(CoreError::font("所选路径不是字体文件")); }
        if meta.len() as u64 > MAX_FONT_FILE_BYTES {
            return Err(CoreError::font("字体文件超过 32 MB 上限，已拒绝导入"));
        }
        let original_name = source.file_name().and_then(|s| s.to_str()).unwrap_or("font.ttf").to_string();
        // Explicit basename guard: never keep caller-supplied relative directories.
        if original_name.contains('\\') || original_name.contains('/') || original_name.contains("..") {
            return Err(CoreError::security("字体文件名包含非法路径字符"));
        }
        let bytes = std::fs::read(source)?;
        let inspection = validate_and_inspect_font(&bytes, &original_name)?;

        let _g = self.lock.lock().unwrap();
        let mut list = self.read_index()?;
        let sha = inspection.sha256.clone();
        if let Some(existing) = list.iter().find(|f| f.sha256 == sha).cloned() {
            return Ok(existing);
        }

        let id = sha[..16].to_string();
        let ext = inspection.format.ext();
        let stored_name = format!("{id}.{ext}");
        let target = self.paths.font_library_dir().join(&stored_name);
        std::fs::create_dir_all(self.paths.font_library_dir())?;
        atomic_write_bytes(&target, &bytes)?;

        let label = custom_label
            .as_deref()
            .and_then(sanitize_font_label)
            .or(inspection.detected_family)
            .or_else(|| {
                let stem = Path::new(&original_name).file_stem().and_then(|s| s.to_str()).unwrap_or("Custom Font");
                sanitize_font_label(stem)
            })
            .unwrap_or_else(|| "Imported Font".to_string());

        let record = CustomFont {
            id: id.clone(),
            css_family: format!("va-custom-{id}"),
            family: label,
            file_name: original_name,
            ext: ext.to_string(),
            sha256: sha,
            size_bytes: bytes.len() as u64,
            imported_at_unix: now_unix_secs(),
        };
        list.push(record.clone());
        self.write_index(&list)?;
        Ok(record)
    }

    pub fn read_base64(&self, id: &str) -> CoreResult<(CustomFont, String)> {
        if !is_valid_font_id(id) {
            return Err(CoreError::security("非法的自定义字体 ID"));
        }
        let _g = self.lock.lock().unwrap();
        let list = self.read_index()?;
        let rec = list.into_iter().find(|f| f.id == id).ok_or_else(|| CoreError::font("自定义字体不存在或已删除"))?;
        let path = self.stored_path_for(&rec)?;
        let canonical_lib = self.paths.font_library_dir().canonicalize()?;
        let canonical_file = path.canonicalize()?;
        if !canonical_file.starts_with(&canonical_lib) {
            return Err(CoreError::security("字体库路径逃逸检查未通过"));
        }
        let bytes = std::fs::read(canonical_file)?;
        Ok((rec, base64_encode(&bytes)))
    }

    pub fn delete(&self, id: &str) -> CoreResult<Vec<CustomFont>> {
        if !is_valid_font_id(id) {
            return Err(CoreError::security("非法的自定义字体 ID"));
        }
        let _g = self.lock.lock().unwrap();
        let mut list = self.read_index()?;
        if let Some(pos) = list.iter().position(|f| f.id == id) {
            let rec = list.remove(pos);
            let path = self.stored_path_for(&rec)?;
            let canonical_lib = self.paths.font_library_dir().canonicalize()?;
            if path.exists() {
                let canonical_file = path.canonicalize()?;
                if canonical_file.starts_with(&canonical_lib) {
                    std::fs::remove_file(canonical_file)?;
                } else {
                    return Err(CoreError::security("拒绝删除字体库目录之外的文件"));
                }
            }
            self.write_index(&list)?;
        }
        Ok(list)
    }

    pub fn list_system_fonts(&self) -> Vec<String> {
        list_system_font_families()
    }
}

pub fn is_valid_font_id(id: &str) -> bool {
    id.len() == 16 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

#[cfg(windows)]
pub fn list_system_font_families() -> Vec<String> {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;

    let mut set = BTreeSet::new();
    let roots = [
        (RegKey::predef(HKEY_LOCAL_MACHINE), "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts"),
        (RegKey::predef(HKEY_CURRENT_USER), "Software\\Microsoft\\Windows NT\\CurrentVersion\\Fonts"),
    ];
    for (root, subkey) in roots {
        if let Ok(key) = root.open_subkey(subkey) {
            for item in key.enum_values() {
                if let Ok((name, _)) = item {
                    for family in parse_registry_font_value(&name) {
                        set.insert(family);
                    }
                }
            }
        }
    }
    set.into_iter().collect()
}

#[cfg(not(windows))]
pub fn list_system_font_families() -> Vec<String> {
    vec!["Segoe UI", "Consolas", "Arial", "Courier New", "Verdana"].into_iter().map(String::from).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::unique_stamp;

    #[test]
    fn parses_real_windows_font_names_readonly() {
        let consola = std::fs::read("C:\\Windows\\Fonts\\consola.ttf").expect("consola.ttf present");
        let c = validate_and_inspect_font(&consola, "consola.ttf").unwrap();
        assert_eq!(c.format, FontFormat::Ttf);
        assert_eq!(c.detected_family.as_deref(), Some("Consolas"));

        let segoe = std::fs::read("C:\\Windows\\Fonts\\segoeui.ttf").expect("segoeui.ttf present");
        let s = validate_and_inspect_font(&segoe, "segoeui.ttf").unwrap();
        assert_eq!(s.detected_family.as_deref(), Some("Segoe UI"));

        let yahei = std::fs::read("C:\\Windows\\Fonts\\msyh.ttc").expect("msyh.ttc present");
        let y = validate_and_inspect_font(&yahei, "msyh.ttc").unwrap();
        assert_eq!(y.format, FontFormat::Ttc);
        assert!(y.detected_family.as_deref().unwrap_or("").contains("YaHei"));
    }

    #[test]
    fn rejects_fake_or_truncated_fonts() {
        assert!(validate_and_inspect_font(b"not a real font file at all, padded to forty-four bytes!!", "fake.ttf").is_err());
        let mut fake = vec![0u8; 128];
        fake[0..4].copy_from_slice(b"\x00\x01\x00\x00");
        fake[4..6].copy_from_slice(&4u16.to_be_bytes()); // claims 4 tables beyond EOF
        assert!(validate_and_inspect_font(&fake, "fake.ttf").is_err());
    }

    #[test]
    fn registry_font_name_parsing() {
        assert_eq!(parse_registry_font_value("Arial Bold Italic (TrueType)"), vec!["Arial"]);
        assert_eq!(
            parse_registry_font_value("Microsoft YaHei & Microsoft YaHei UI (TrueType)"),
            vec!["Microsoft YaHei", "Microsoft YaHei UI"]
        );
        assert_eq!(parse_registry_font_value("Cascadia Mono Regular (TrueType)"), vec!["Cascadia Mono"]);
        assert_eq!(parse_registry_font_value("Segoe UI Variable Text (TrueType)"), vec!["Segoe UI Variable Text"]);
    }

    #[test]
    fn import_store_read_and_delete_stay_inside_library() {
        let base = std::env::temp_dir().join(format!("va-font-test-{}", unique_stamp()));
        let src_dir = base.join("src");
        std::fs::create_dir_all(&src_dir).unwrap();
        let source_file = src_dir.join("my-font.ttf");
        std::fs::copy("C:\\Windows\\Fonts\\consola.ttf", &source_file).unwrap();

        let paths = AppPaths::new(base.join("appdata"));
        paths.ensure().unwrap();
        let mgr = FontManager::new(paths.clone());
        let rec = mgr.import_file(&source_file, None).unwrap();
        assert_eq!(rec.family, "Consolas");
        assert!(rec.css_family.starts_with("va-custom-"));

        // Duplicate import returns same record (dedup by SHA256).
        let dup = mgr.import_file(&source_file, None).unwrap();
        assert_eq!(rec.id, dup.id);

        let (loaded, b64) = mgr.read_base64(&rec.id).unwrap();
        assert_eq!(loaded.id, rec.id);
        assert!(!b64.is_empty());

        // Traversal IDs rejected before touching disk.
        assert!(mgr.read_base64("../../settings").is_err());
        assert!(mgr.delete("../../").is_err());

        // Deleting library copy never touches original source file.
        mgr.delete(&rec.id).unwrap();
        assert!(source_file.exists());
        assert_eq!(mgr.list().unwrap().len(), 0);

        // Original C: system font also untouched.
        assert!(Path::new("C:\\Windows\\Fonts\\consola.ttf").exists());
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn list_system_fonts_returns_populated_list() {
        let fonts = list_system_font_families();
        assert!(fonts.len() > 20, "expected installed Windows fonts, got {}", fonts.len());
        assert!(fonts.iter().any(|f| f.contains("Consolas") || f.contains("Segoe UI")));
    }
}
