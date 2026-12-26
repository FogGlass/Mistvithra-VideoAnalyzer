use serde_json::Value;
use std::path::{Path, PathBuf};

use super::types::{MediaMetadata, StreamInfo};
use crate::error::{CoreError, CoreResult};

pub const SUPPORTED_CONTAINER_EXTS: &[&str] = &["mp4", "mkv", "mov", "webm", "avi", "ts", "m4v"];

pub fn is_supported_container(path: &Path) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .map(|e| SUPPORTED_CONTAINER_EXTS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn parse_f64_opt(v: &Value) -> Option<f64> {
    match v {
        Value::String(s) if s != "N/A" => s.parse::<f64>().ok().filter(|x| x.is_finite()),
        Value::Number(n) => n.as_f64().filter(|x| x.is_finite()),
        _ => None,
    }
}
fn parse_u32_opt(v: &Value) -> Option<u32> {
    match v {
        Value::String(s) if s != "N/A" => s.parse::<u32>().ok(),
        Value::Number(n) => n.as_u64().and_then(|x| u32::try_from(x).ok()),
        _ => None,
    }
}
fn str_opt(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(|x| x.as_str()).map(str::trim).filter(|s| !s.is_empty() && *s != "N/A").map(str::to_string)
}

pub fn hdr_label(transfer: Option<&str>, primaries: Option<&str>) -> Option<String> {
    match (transfer, primaries) {
        (Some("smpte2084"), Some("bt2020")) => Some("HDR10 / PQ (BT.2020 · SMPTE ST 2084)".into()),
        (Some("arib-std-b67"), _) => Some("HLG (Hybrid Log-Gamma)".into()),
        (Some("smpte2084"), _) => Some("PQ 传递函数 (SMPTE ST 2084)".into()),
        _ => None,
    }
}

fn parse_stream(v: &Value) -> Option<StreamInfo> {
    // Optional fields MUST NOT use `?` here: missing sample_rate on video or width on audio is normal.
    let index = parse_u32_opt(&v["index"])? as usize;
    let codec_type = str_opt(v, "codec_type").unwrap_or_else(|| "other".into());
    let pix_fmt = str_opt(v, "pix_fmt");
    let bits_raw = str_opt(v, "bits_per_raw_sample").and_then(|s| s.parse::<u8>().ok()).filter(|b| *b > 0);
    let color_transfer = str_opt(v, "color_transfer");
    let color_primaries = str_opt(v, "color_primaries");
    let is_default = v.get("disposition").and_then(|d| d.get("default")).and_then(|x| x.as_i64()).unwrap_or(0) == 1;
    Some(StreamInfo {
        index,
        codec_type,
        codec_name: str_opt(v, "codec_name"),
        codec_long_name: str_opt(v, "codec_long_name"),
        profile: str_opt(v, "profile"),
        width: parse_u32_opt(&v["width"]),
        height: parse_u32_opt(&v["height"]),
        pix_fmt,
        bit_depth: bits_raw,
        color_space: str_opt(v, "color_space"),
        hdr_hint: hdr_label(color_transfer.as_deref(), color_primaries.as_deref()),
        color_transfer,
        color_primaries,
        r_frame_rate: str_opt(v, "r_frame_rate"),
        avg_frame_rate: str_opt(v, "avg_frame_rate"),
        duration_sec: parse_f64_opt(&v["duration"]),
        reported_bit_rate: parse_f64_opt(&v["bit_rate"]),
        sample_rate: parse_u32_opt(&v["sample_rate"]),
        channels: parse_u32_opt(&v["channels"]),
        channel_layout: str_opt(v, "channel_layout"),
        language: v.get("tags").and_then(|t| t.get("language")).and_then(|x| x.as_str()).map(str::to_string),
        time_base: str_opt(v, "time_base"),
        is_default,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sparse_optional_fields_do_not_drop_streams() {
        let dir = std::env::temp_dir().join(format!("va-probe-json-{}", crate::util::unique_stamp()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("sparse.mp4");
        std::fs::write(&f, vec![1u8; 1024]).unwrap();
        let json = r#"{
            "format": { "filename": "sparse.mp4", "format_name": "mov,mp4", "duration": "10.000000", "size": "1024" },
            "streams": [
                { "index": 0, "codec_type": "video", "codec_name": "h264", "width": 1920, "height": 1080, "time_base": "1/15360", "disposition": { "default": 1 } },
                { "index": 1, "codec_type": "audio", "codec_name": "aac", "sample_rate": "48000", "channels": 2, "disposition": { "default": 1 } }
            ]
        }"#;
        let meta = parse_ffprobe_metadata_json(json, &f).unwrap();
        assert_eq!(meta.video_streams.len(), 1);
        assert_eq!(meta.audio_streams.len(), 1);
        assert_eq!(meta.video_streams[0].width, Some(1920));
        assert_eq!(meta.video_streams[0].sample_rate, None);
        assert_eq!(meta.audio_streams[0].width, None);
        assert_eq!(meta.audio_streams[0].channels, Some(2));
        assert!((meta.file_avg_mbps_from_bytes.unwrap() - (1024.0 * 8.0 / 10.0 / 1e6)).abs() < 1e-12);
        std::fs::remove_dir_all(&dir).ok();
    }
}

pub fn parse_ffprobe_metadata_json(json_text: &str, file_path: &Path) -> CoreResult<MediaMetadata> {
    let root: Value = serde_json::from_str(json_text).map_err(|e| CoreError::probe(format!("ffprobe 元数据 JSON 解析失败: {e}")))?;
    let fs_meta = std::fs::metadata(file_path).map_err(|e| CoreError::invalid(format!("无法读取文件信息: {e}")))?;
    let file_name = file_path.file_name().and_then(|s| s.to_str()).unwrap_or("unknown").to_string();

    let fmt = root.get("format").cloned().unwrap_or(Value::Object(Default::default()));
    let format_name = str_opt(&fmt, "format_name");
    let container_duration_sec = parse_f64_opt(&fmt["duration"]);
    let container_reported_bit_rate = parse_f64_opt(&fmt["bit_rate"]);
    let file_avg_mbps_from_bytes = container_duration_sec.filter(|d| *d > 0.0)
        .map(|d| (fs_meta.len() as f64 * 8.0) / (d * 1e6));

    let mut format_tags = std::collections::BTreeMap::new();
    if let Some(obj) = fmt.get("tags").and_then(|t| t.as_object()) {
        for (k, v) in obj {
            if let Some(s) = v.as_str() { format_tags.insert(k.clone(), s.to_string()); }
        }
    }

    let mut video_streams = Vec::new();
    let mut audio_streams = Vec::new();
    let mut other_stream_count = 0;
    for s in root.get("streams").and_then(|x| x.as_array()).cloned().unwrap_or_default() {
        if let Some(info) = parse_stream(&s) {
            match info.codec_type.as_str() {
                "video" => video_streams.push(info),
                "audio" => audio_streams.push(info),
                _ => other_stream_count += 1,
            }
        }
    }

    let mut warnings = Vec::new();
    if video_streams.is_empty() {
        warnings.push("未检测到视频流（文件可能仅含音频或已损坏）".into());
    }
    if container_duration_sec.is_none() {
        warnings.push("容器未声明有效时长；时间轴将使用数据包时间戳覆盖范围".into());
    }
    if video_streams.len() > 1 {
        warnings.push(format!("检测到 {} 条视频流，可在工具栏切换主分析视频流", video_streams.len()));
    }

    let default_video_index = video_streams.iter().find(|s| s.is_default).or_else(|| video_streams.first()).map(|s| s.index);
    let default_audio_index = audio_streams.iter().find(|s| s.is_default).or_else(|| audio_streams.first()).map(|s| s.index);

    Ok(MediaMetadata {
        file_path: file_path.to_string_lossy().to_string(),
        file_name,
        file_size_bytes: fs_meta.len(),
        format_name,
        format_long_name: str_opt(&fmt, "format_long_name"),
        container_duration_sec,
        container_reported_bit_rate,
        file_avg_mbps_from_bytes,
        format_tags,
        video_streams,
        audio_streams,
        other_stream_count,
        default_video_index,
        default_audio_index,
        warnings,
    })
}

pub fn normalize_existing_file(path: &str) -> CoreResult<PathBuf> {
    let p = PathBuf::from(path);
    if !p.exists() { return Err(CoreError::invalid(format!("文件不存在: {path}"))); }
    let canon = p.canonicalize()?;
    if !canon.is_file() { return Err(CoreError::invalid("所选路径不是文件")); }
    Ok(canon)
}
