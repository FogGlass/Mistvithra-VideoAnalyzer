use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TimeBasis {
    Pts,
    Dts,
}

impl TimeBasis {
    pub fn from_str_lossy(s: &str) -> Self {
        if s.eq_ignore_ascii_case("dts") { Self::Dts } else { Self::Pts }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamInfo {
    pub index: usize,
    pub codec_type: String,
    pub codec_name: Option<String>,
    pub codec_long_name: Option<String>,
    pub profile: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub pix_fmt: Option<String>,
    pub bit_depth: Option<u8>,
    pub color_space: Option<String>,
    pub color_transfer: Option<String>,
    pub color_primaries: Option<String>,
    pub hdr_hint: Option<String>,
    pub r_frame_rate: Option<String>,
    pub avg_frame_rate: Option<String>,
    pub duration_sec: Option<f64>,
    pub reported_bit_rate: Option<f64>,
    pub sample_rate: Option<u32>,
    pub channels: Option<u32>,
    pub channel_layout: Option<String>,
    pub language: Option<String>,
    pub time_base: Option<String>,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaMetadata {
    pub file_path: String,
    pub file_name: String,
    pub file_size_bytes: u64,
    pub format_name: Option<String>,
    pub format_long_name: Option<String>,
    pub container_duration_sec: Option<f64>,
    pub container_reported_bit_rate: Option<f64>,
    /// Computed directly from file bytes * 8 / container duration (includes mux overhead & all streams).
    pub file_avg_mbps_from_bytes: Option<f64>,
    pub format_tags: std::collections::BTreeMap<String, String>,
    pub video_streams: Vec<StreamInfo>,
    pub audio_streams: Vec<StreamInfo>,
    pub other_stream_count: usize,
    pub default_video_index: Option<usize>,
    pub default_audio_index: Option<usize>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewBucket {
    pub start: f64,
    pub end: f64,
    pub duration: f64,
    pub video_mbps: f64,
    pub audio_kbps: f64,
    pub total_mbps: f64,
    pub video_bytes: u64,
    pub audio_bytes: u64,
    pub video_packets: u64,
    pub audio_packets: u64,
    pub keyframe_packets: u64,
    pub video_gap: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Discontinuity {
    pub stream_index: usize,
    /// Relative timeline position where jump was observed (DTS arrival order).
    pub time_sec: f64,
    pub kind: String,
    pub delta_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntervalStats {
    pub start_sec: f64,
    pub end_sec: f64,
    pub duration_sec: f64,
    pub video_stream_index: usize,
    pub audio_stream_index: Option<usize>,
    pub video_bytes: u64,
    pub audio_bytes: u64,
    pub video_packets: u64,
    pub audio_packets: u64,
    pub keyframe_packets: u64,
    pub video_avg_mbps: f64,
    pub audio_avg_kbps: f64,
    pub total_avg_mbps: f64,
    pub peak_video_bucket_mbps: f64,
    pub peak_video_bucket_time: f64,
    pub peak_total_bucket_mbps: f64,
    pub min_video_bucket_mbps: f64,
    pub zero_video_buckets: u64,
    pub avg_keyframe_interval_sec: Option<f64>,
    pub keyframe_times_sec: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeakItem {
    pub kind: String,
    pub time_sec: f64,
    pub end_sec: f64,
    pub value: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delta: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mean: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub std_dev: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cv: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub metadata: MediaMetadata,
    pub duration_sec: f64,
    pub fine_bucket_sec: f64,
    pub basis: TimeBasis,
    pub unassigned_packets: u64,
    pub unassigned_bytes: u64,
    pub dts_fallback_packets: u64,
    pub total_packets: u64,
    pub discontinuities: Vec<Discontinuity>,
    pub stderr_warnings: Vec<String>,
    pub analyzed_file_size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisProgress {
    pub job_id: String,
    pub file_path: String,
    pub phase: String,
    pub packets_processed: u64,
    pub current_time_sec: f64,
    pub estimated_percent: Option<f64>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FpsBucket {
    pub start: f64,
    pub end: f64,
    pub fps: f64,
    pub frame_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameTypeStat {
    pub frame_type: String,
    pub count: u64,
    pub total_bytes: u64,
    pub avg_bytes: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GopEntry {
    pub index: usize,
    pub keyframe_time_sec: f64,
    pub end_sec: f64,
    pub duration_sec: f64,
    pub frame_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameAnalysisResult {
    pub stream_index: usize,
    pub frame_count: u64,
    pub keyframe_count: u64,
    pub decoded_span_sec: f64,
    pub avg_fps: Option<f64>,
    pub fps_buckets: Vec<FpsBucket>,
    pub type_stats: Vec<FrameTypeStat>,
    pub gops: Vec<GopEntry>,
    pub avg_gop_frames: Option<f64>,
    pub avg_gop_sec: Option<f64>,
    pub min_gop_sec: Option<f64>,
    pub max_gop_sec: Option<f64>,
}
