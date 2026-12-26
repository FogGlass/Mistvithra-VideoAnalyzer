use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tokio_util::sync::CancellationToken;
use va_core::analysis::export::{buckets_to_csv, build_json_report, write_export_file};
use va_core::analysis::{AnalysisEngine, AnalysisProgress, AnalysisSession, FrameAnalysisResult, IntervalStats, MediaMetadata, PeakItem, SessionSummary, TimeBasis, ViewBucket};
use va_core::{CoreError, CoreResult};

use crate::state::{ActiveJob, AppState};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobFinishedPayload {
    pub job_id: String,
    pub summary: SessionSummary,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobFailedPayload {
    pub job_id: String,
    pub file_path: String,
    pub error: CoreError,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobIdPayload {
    pub job_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewSeriesResponse {
    pub effective_bucket_sec: f64,
    pub duration_sec: f64,
    pub buckets: Vec<ViewBucket>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameJobStarted {
    pub frame_job_id: String,
    pub session_job_id: String,
}

fn valid_job_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 80 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn default_streams(session: &AnalysisSession, v: Option<usize>, a: Option<usize>) -> (usize, Option<usize>) {
    let vi = v.or(session.summary.metadata.default_video_index).or_else(|| session.stream_indices(true).into_iter().next());
    let ai = a.or(session.summary.metadata.default_audio_index).or_else(|| session.stream_indices(false).into_iter().next());
    (vi.unwrap_or(0), ai)
}

#[tauri::command]
pub fn start_analysis(
    app: AppHandle,
    state: State<'_, AppState>,
    job_id: String,
    file_path: String,
    basis: Option<String>,
    video_stream_index: Option<usize>,
    audio_stream_index: Option<usize>,
) -> CoreResult<String> {
    if !valid_job_id(&job_id) { return Err(CoreError::invalid("非法任务 ID")); }
    if file_path.trim().is_empty() { return Err(CoreError::invalid("文件路径为空")); }

    // Cancel previous active analysis if user opened a new file (single foreground pipeline, deterministic).
    let to_cancel: Vec<String> = state.jobs.active.lock().map(|m| m.keys().cloned().collect()).unwrap_or_default();
    for old in to_cancel { state.jobs.cancel_job(&old); }

    let cancel = CancellationToken::new();
    state.jobs.active.lock().map_err(|_| CoreError::task("任务锁异常"))?.insert(job_id.clone(), ActiveJob { cancel: cancel.clone(), file_path: file_path.clone() });

    let ffmpeg_mgr = state.ffmpeg.clone();
    let settings = state.settings.clone();
    let jobs = state.jobs.clone();
    let job_id_return = job_id.clone();

    tauri::async_runtime::spawn(async move {
        let prog_app = app.clone();
        let prog_job = job_id.clone();
        let prog_file = file_path.clone();
        let cb: Arc<dyn Fn(AnalysisProgress) + Send + Sync> = Arc::new(move |p| {
            let _ = prog_app.emit("analysis-progress", p);
        });

        let outcome: CoreResult<Arc<Mutex<AnalysisSession>>> = async {
            let ffmpeg_paths = ffmpeg_mgr.resolve_verified_paths().await?;
            let _ = app.emit("analysis-progress", AnalysisProgress {
                job_id: prog_job.clone(), file_path: prog_file.clone(), phase: "metadata".into(),
                packets_processed: 0, current_time_sec: 0.0, estimated_percent: Some(2.0),
                message: format!("使用独立 FFprobe（{}）读取容器与编码信息…", ffmpeg_paths.version),
            });
            let engine = AnalysisEngine::new(&ffmpeg_paths.ffprobe_exe);
            let meta: MediaMetadata = engine.probe(&file_path, &cancel).await?;
            let _ = video_stream_index;
            let _ = audio_stream_index;
            let session = engine.analyze_packets(
                &meta,
                &va_core::analysis::engine::AnalyzeOptions { basis: TimeBasis::from_str_lossy(basis.as_deref().unwrap_or("pts")), bucket_sec_hint: 1.0 },
                Some(prog_job.clone()), cancel.clone(), Some(cb.clone()),
            ).await?;
            Ok(Arc::new(Mutex::new(session)))
        }.await;

        if let Ok(mut m) = jobs.active.lock() { m.remove(&job_id); }

        match outcome {
            Ok(session_arc) => {
                let summary = session_arc.lock().map(|s| s.summary.clone()).ok();
                if let Some(sum) = summary {
                    let _ = settings.record_recent(&file_path);
                    jobs.insert_session(&job_id, session_arc);
                    let _ = app.emit("analysis-completed", JobFinishedPayload { job_id: job_id.clone(), summary: sum });
                }
            }
            Err(e) => {
                if e.code == "CANCELLED" || cancel.is_cancelled() {
                    let _ = app.emit("analysis-cancelled", JobIdPayload { job_id: job_id.clone() });
                } else {
                    let _ = app.emit("analysis-failed", JobFailedPayload { job_id: job_id.clone(), file_path: file_path.clone(), error: e });
                }
            }
        }
    });

    Ok(job_id_return)
}

#[tauri::command]
pub fn cancel_analysis(state: State<'_, AppState>, job_id: String) -> bool {
    state.jobs.cancel_job(&job_id)
}

#[tauri::command]
pub fn get_session_summary(state: State<'_, AppState>, job_id: String) -> CoreResult<SessionSummary> {
    let s = state.jobs.get_session(&job_id).ok_or_else(|| CoreError::task("分析会话不存在或已被淘汰"))?;
    let sum = s.lock().map_err(|_| CoreError::task("会话锁异常"))?.summary.clone();
    Ok(sum)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedSessionEntry {
    pub job_id: String,
    pub summary: SessionSummary,
}

#[tauri::command]
pub fn list_cached_sessions(state: State<'_, AppState>) -> Vec<CachedSessionEntry> {
    state.jobs.list_session_entries().into_iter().filter_map(|(job_id, s)| {
        s.lock().ok().map(|g| CachedSessionEntry { job_id, summary: g.summary.clone() })
    }).collect()
}

#[tauri::command]
pub fn get_view_buckets(
    state: State<'_, AppState>, job_id: String, start_sec: f64, end_sec: f64, bucket_sec: f64,
    video_stream_index: Option<usize>, audio_stream_index: Option<usize>,
) -> CoreResult<ViewSeriesResponse> {
    let s = state.jobs.get_session(&job_id).ok_or_else(|| CoreError::task("分析会话不存在或已过期"))?;
    let guard = s.lock().map_err(|_| CoreError::task("会话锁异常"))?;
    let (vi, ai) = default_streams(&guard, video_stream_index, audio_stream_index);
    let (effective_bucket_sec, buckets) = guard.try_view(vi, ai, start_sec, end_sec, bucket_sec)?;
    Ok(ViewSeriesResponse { effective_bucket_sec, duration_sec: guard.summary.duration_sec, buckets })
}

#[tauri::command]
pub fn get_interval_stats(
    state: State<'_, AppState>, job_id: String, start_sec: f64, end_sec: f64, bucket_sec: f64,
    video_stream_index: Option<usize>, audio_stream_index: Option<usize>,
) -> CoreResult<IntervalStats> {
    let s = state.jobs.get_session(&job_id).ok_or_else(|| CoreError::task("分析会话不存在或已过期"))?;
    let guard = s.lock().map_err(|_| CoreError::task("会话锁异常"))?;
    let (vi, ai) = default_streams(&guard, video_stream_index, audio_stream_index);
    guard.interval_stats(vi, ai, start_sec, end_sec, bucket_sec)
}

#[tauri::command]
pub fn get_peaks(
    state: State<'_, AppState>, job_id: String, kind: String, start_sec: f64, end_sec: f64, bucket_sec: f64,
    limit: Option<usize>, video_stream_index: Option<usize>, audio_stream_index: Option<usize>, metric_total: Option<bool>,
) -> CoreResult<Vec<PeakItem>> {
    let s = state.jobs.get_session(&job_id).ok_or_else(|| CoreError::task("分析会话不存在或已过期"))?;
    let guard = s.lock().map_err(|_| CoreError::task("会话锁异常"))?;
    let (vi, ai) = default_streams(&guard, video_stream_index, audio_stream_index);
    guard.peaks(&kind, vi, ai, start_sec, end_sec, bucket_sec, limit.unwrap_or(12).min(100), metric_total.unwrap_or(false))
}

#[tauri::command]
pub fn start_frame_scan(
    app: AppHandle, state: State<'_, AppState>, frame_job_id: String, session_job_id: String, video_stream_index: Option<usize>,
) -> CoreResult<String> {
    if !valid_job_id(&frame_job_id) { return Err(CoreError::invalid("非法帧扫描任务 ID")); }
    let session_handle = state.jobs.get_session(&session_job_id).ok_or_else(|| CoreError::task("分析会话不存在"))?;
    let meta = session_handle.lock().map_err(|_| CoreError::task("会话锁异常"))?.summary.metadata.clone();
    let v_idx = video_stream_index.or(meta.default_video_index).ok_or_else(|| CoreError::invalid("没有可用视频流"))?;

    let cancel = CancellationToken::new();
    state.jobs.frame_jobs.lock().map_err(|_| CoreError::task("锁异常"))?.insert(frame_job_id.clone(), cancel.clone());
    let ffmpeg_mgr = state.ffmpeg.clone();
    let jobs = state.jobs.clone();

    let frame_job_id_return = frame_job_id.clone();
    tauri::async_runtime::spawn(async move {
        let res: CoreResult<FrameAnalysisResult> = async {
            let fp = ffmpeg_mgr.resolve_verified_paths().await?;
            let engine = AnalysisEngine::new(&fp.ffprobe_exe);
            let cb_app = app.clone();
            let cb: Arc<dyn Fn(AnalysisProgress) + Send + Sync> = Arc::new(move |p| { let _ = cb_app.emit("frame-scan-progress", p); });
            engine.analyze_frames(&meta, v_idx, Some(frame_job_id.clone()), cancel.clone(), Some(cb)).await
        }.await;
        if let Ok(mut m) = jobs.frame_jobs.lock() { m.remove(&frame_job_id); }
        match res {
            Ok(r) => {
                if let Ok(mut map) = jobs.frame_results.lock() { map.insert(session_job_id.clone(), r.clone()); }
                let _ = app.emit("frame-scan-completed", serde_json::json!({ "sessionJobId": session_job_id, "frameJobId": frame_job_id, "result": r }));
            }
            Err(e) => {
                let _ = app.emit("frame-scan-failed", serde_json::json!({ "sessionJobId": session_job_id, "frameJobId": frame_job_id, "cancelled": e.code == "CANCELLED", "error": e }));
            }
        }
    });
    Ok(frame_job_id_return)
}

#[tauri::command]
pub fn cancel_frame_scan(state: State<'_, AppState>, frame_job_id: String) -> bool {
    if let Ok(mut m) = state.jobs.frame_jobs.lock() {
        if let Some(t) = m.remove(&frame_job_id) { t.cancel(); return true; }
    }
    false
}

#[tauri::command]
pub fn get_frame_result(state: State<'_, AppState>, session_job_id: String) -> Option<FrameAnalysisResult> {
    state.jobs.frame_results.lock().ok()?.get(&session_job_id).cloned()
}

#[tauri::command]
pub fn export_analysis(
    state: State<'_, AppState>, job_id: String, format: String, start_sec: f64, end_sec: f64, bucket_sec: f64,
    video_stream_index: Option<usize>, audio_stream_index: Option<usize>, target_path: String,
) -> CoreResult<String> {
    if target_path.trim().is_empty() { return Err(CoreError::invalid("缺少导出目标路径")); }
    let s = state.jobs.get_session(&job_id).ok_or_else(|| CoreError::task("分析会话不存在"))?;
    let guard = s.lock().map_err(|_| CoreError::task("会话锁异常"))?;
    let (vi, ai) = default_streams(&guard, video_stream_index, audio_stream_index);
    let (eff, buckets) = guard.try_view(vi, ai, start_sec, end_sec, bucket_sec)?;

    let target = PathBuf::from(&target_path);
    if format.eq_ignore_ascii_case("csv") {
        let csv = buckets_to_csv(&guard.summary, vi, ai, &buckets, eff);
        write_export_file(&target, csv.as_bytes())?;
    } else if format.eq_ignore_ascii_case("json") {
        let stats = guard.interval_stats(vi, ai, start_sec, end_sec, eff)?;
        let peaks = guard.peaks("top", vi, ai, start_sec, end_sec, eff, 20, false)?;
        let bytes = build_json_report(&guard.summary, &stats, eff, &buckets, &peaks)?;
        write_export_file(&target, &bytes)?;
    } else {
        return Err(CoreError::invalid("导出格式只支持 csv 或 json"));
    }
    Ok(target.to_string_lossy().to_string())
}
