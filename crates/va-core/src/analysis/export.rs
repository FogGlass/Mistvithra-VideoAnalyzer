use serde::Serialize;
use std::path::Path;

use super::types::*;
use crate::error::{CoreError, CoreResult};
use crate::util::atomic_write_bytes;

fn csv_escape(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

pub fn buckets_to_csv(summary: &SessionSummary, video_idx: usize, audio_idx: Option<usize>, buckets: &[ViewBucket], effective_bucket_sec: f64) -> String {
    let mut out = String::from("record_type,field,value\n");
    out.push_str(&format!("metadata,file_name,{}\n", csv_escape(&summary.metadata.file_name)));
    out.push_str(&format!("metadata,file_path,{}\n", csv_escape(&summary.metadata.file_path)));
    out.push_str(&format!("metadata,time_basis,{}\n", if summary.basis == TimeBasis::Pts { "pts_time" } else { "dts_time" }));
    out.push_str(&format!("metadata,effective_bucket_sec,{:.4}\n", effective_bucket_sec));
    out.push_str(&format!("metadata,video_stream_index,{}\n", video_idx));
    out.push_str(&format!("metadata,audio_stream_index,{}\n", audio_idx.map(|v| v.to_string()).unwrap_or_else(|| "none".into())));
    out.push_str(&format!("metadata,total_file_avg_mbps_from_bytes,{}\n", summary.metadata.file_avg_mbps_from_bytes.map(|v| format!("{:.6}", v)).unwrap_or_default()));
    out.push_str("bucket,start_sec,end_sec,duration_sec,video_mbps,audio_kbps,total_mbps,video_bytes,audio_bytes,video_packets,audio_packets,keyframe_packets,video_gap\n");
    for b in buckets {
        out.push_str(&format!(
            "bucket,{:.6},{:.6},{:.6},{:.6},{:.4},{:.6},{},{},{},{},{},{}\n",
            b.start, b.end, b.duration, b.video_mbps, b.audio_kbps, b.total_mbps,
            b.video_bytes, b.audio_bytes, b.video_packets, b.audio_packets, b.keyframe_packets, if b.video_gap { 1 } else { 0 }
        ));
    }
    out
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisReport<'a> {
    pub report_type: &'static str,
    pub generator: &'static str,
    pub summary: &'a SessionSummary,
    pub interval_stats: &'a IntervalStats,
    pub effective_bucket_sec: f64,
    pub buckets: &'a [ViewBucket],
    pub peaks: &'a [PeakItem],
}

pub fn build_json_report(
    summary: &SessionSummary,
    interval: &IntervalStats,
    effective_bucket_sec: f64,
    buckets: &[ViewBucket],
    peaks: &[PeakItem],
) -> CoreResult<Vec<u8>> {
    let r = AnalysisReport {
        report_type: "video-analyzer-report",
        generator: "Video Analyzer 0.1.0 (va-core, packet-level FFprobe analysis)",
        summary,
        interval_stats: interval,
        effective_bucket_sec,
        buckets,
        peaks,
    };
    Ok(serde_json::to_vec_pretty(&r)?)
}

pub fn write_export_file(path: &Path, bytes: &[u8]) -> CoreResult<()> {
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    if ext != "csv" && ext != "json" {
        return Err(CoreError::invalid("导出文件扩展名必须是 .csv 或 .json"));
    }
    if path.file_name().is_none() { return Err(CoreError::invalid("导出路径无效")); }
    atomic_write_bytes(path, bytes)
}
