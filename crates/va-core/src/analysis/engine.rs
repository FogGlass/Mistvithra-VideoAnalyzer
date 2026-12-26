use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{ChildStderr, Command};
use tokio::time::MissedTickBehavior;
use tokio_util::sync::CancellationToken;

use super::aggregate::{CompactPacket, StreamAccumulator};
use super::probe::{is_supported_container, normalize_existing_file, parse_ffprobe_metadata_json};
use super::session::AnalysisSession;
use super::types::*;
use crate::error::{CoreError, CoreResult};
use crate::util::{choose_fine_bucket_sec, configure_no_window, unique_stamp};

pub type AnalysisProgressCallback = Arc<dyn Fn(AnalysisProgress) + Send + Sync>;

#[derive(Debug, Clone)]
pub struct AnalyzeOptions {
    pub basis: TimeBasis,
    pub bucket_sec_hint: f64,
}

#[derive(Debug, Clone)]
pub struct AnalysisEngine {
    pub ffprobe_path: PathBuf,
}

impl AnalysisEngine {
    pub fn new(ffprobe_path: impl Into<PathBuf>) -> Self {
        Self { ffprobe_path: ffprobe_path.into() }
    }

    fn command(&self) -> Command {
        let mut cmd = Command::new(&self.ffprobe_path);
        cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        configure_no_window(&mut cmd);
        cmd
    }

    pub async fn probe(&self, raw_path: &str, cancel: &CancellationToken) -> CoreResult<MediaMetadata> {
        let file = normalize_existing_file(raw_path)?;
        if !is_supported_container(&file) {
            return Err(CoreError::invalid("不支持的容器扩展名；支持 MP4、MKV、MOV、WebM、AVI、TS、M4V"));
        }
        if std::fs::metadata(&file)?.len() == 0 {
            return Err(CoreError::probe("文件大小为 0 字节，无法分析"));
        }
        let mut cmd = self.command();
        cmd.args(["-v", "error", "-show_format", "-show_streams", "-of", "json"]).arg(&file);
        let mut child = cmd.spawn().map_err(|e| CoreError::probe(format!("无法启动 ffprobe（{}）: {e}", self.ffprobe_path.display())))?;
        let stdout = child.stdout.take().ok_or_else(|| CoreError::probe("无法读取 ffprobe stdout"))?;
        let stderr = child.stderr.take().ok_or_else(|| CoreError::probe("无法读取 ffprobe stderr"))?;

        let stdout_task = tokio::spawn(async move {
            use tokio::io::AsyncReadExt;
            let mut buf = String::new();
            let mut reader = BufReader::new(stdout);
            reader.read_to_string(&mut buf).await.map(|_| buf)
        });
        let stderr_task = drain_stderr(stderr);

        tokio::select! {
            _ = cancel.cancelled() => {
                let _ = child.start_kill();
                let _ = child.wait().await;
                stderr_task.abort();
                Err(CoreError::cancelled())
            }
            _ = tokio::time::sleep(Duration::from_secs(45)) => {
                let _ = child.start_kill();
                let _ = child.wait().await;
                stderr_task.abort();
                Err(CoreError::probe("ffprobe 元数据探测超时（45 秒）；文件可能损坏或封装头异常"))
            }
            status = child.wait() => {
                let status = status.map_err(|e| CoreError::probe(e.to_string()))?;
                let json = stdout_task.await.map_err(|e| CoreError::probe(e.to_string()))??;
                let err_lines = stderr_task.await.unwrap_or_default();
                if !status.success() {
                    return Err(CoreError::probe(format!("ffprobe 元数据探测失败（退出码 {:?}）：{}", status.code(), tail_lines(&err_lines))));
                }
                let mut meta = parse_ffprobe_metadata_json(&json, &file)?;
                meta.warnings.extend(err_lines.into_iter().take(10));
                Ok(meta)
            }
        }
    }

    pub async fn analyze_packets(
        &self,
        metadata: &MediaMetadata,
        opts: &AnalyzeOptions,
        job_id: Option<String>,
        cancel: CancellationToken,
        progress: Option<AnalysisProgressCallback>,
    ) -> CoreResult<AnalysisSession> {
        let job_id = job_id.unwrap_or_else(unique_stamp);
        let file = PathBuf::from(&metadata.file_path);
        let dur_hint = metadata.container_duration_sec.unwrap_or(1800.0).max(1.0);
        let fine_step = choose_fine_bucket_sec(dur_hint);

        let mut kind_by_index = HashMap::new();
        for v in &metadata.video_streams { kind_by_index.insert(v.index, "video".to_string()); }
        for a in &metadata.audio_streams { kind_by_index.insert(a.index, "audio".to_string()); }

        let mut cmd = self.command();
        cmd.args([
            "-v", "error",
            "-show_packets",
            "-show_entries", "packet=pts_time,dts_time,size,stream_index,codec_type,flags",
            "-of", "compact=p=0",
        ]).arg(&file);

        let mut child = cmd.spawn().map_err(|e| CoreError::probe(format!("无法启动 ffprobe 包扫描: {e}")))?;
        let stdout = child.stdout.take().ok_or_else(|| CoreError::probe("无法读取 ffprobe stdout"))?;
        let stderr = child.stderr.take().ok_or_else(|| CoreError::probe("无法读取 ffprobe stderr"))?;
        let stderr_task = drain_stderr(stderr);
        let mut lines = BufReader::new(stdout).lines();

        let mut accs: HashMap<usize, StreamAccumulator> = HashMap::new();
        let mut min_ts: Option<f64> = None;
        let mut max_ts_end: f64 = 0.0;
        let mut processed: u64 = 0;
        let mut current_t: f64 = 0.0;
        let mut tick = tokio::time::interval(Duration::from_millis(150));
        tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
        let start_instant = std::time::Instant::now();

        loop {
            tokio::select! {
                biased;
                _ = cancel.cancelled() => {
                    let _ = child.start_kill();
                    let _ = child.wait().await;
                    stderr_task.abort();
                    return Err(CoreError::cancelled());
                }
                _ = tick.tick() => {
                    if let Some(cb) = &progress {
                        let est = metadata.container_duration_sec.filter(|d| *d > 0.0).map(|d| ((current_t / d) * 100.0).clamp(0.0, 99.5));
                        cb(AnalysisProgress {
                            job_id: job_id.clone(),
                            file_path: metadata.file_path.clone(),
                            phase: "packets".into(),
                            packets_processed: processed,
                            current_time_sec: current_t,
                            estimated_percent: est,
                            message: format!("已读取 {} 个数据包 · 时间轴 {:.1}s", processed, current_t),
                        });
                    }
                    let _ = start_instant.elapsed();
                }
                line_res = lines.next_line() => {
                    let line = match line_res {
                        Ok(Some(l)) => l,
                        Ok(None) => break,
                        Err(e) => {
                            let _ = child.start_kill();
                            let _ = child.wait().await;
                            return Err(CoreError::probe(format!("读取 ffprobe 输出失败: {e}")));
                        }
                    };
                    processed += 1;
                    let Some(p) = CompactPacket::parse_compact_line(&line) else { continue; };
                    let Some(kind) = kind_by_index.get(&p.stream_index) else { continue; };
                    if let (Some(t), _) = p.timestamp_for(opts.basis) {
                        if min_ts.map(|m| t < m).unwrap_or(true) { min_ts = Some(t); }
                        if t > current_t { current_t = t; }
                    }
                    if p.dts_time.is_some() && p.dts_time.unwrap() > max_ts_end { max_ts_end = p.dts_time.unwrap(); }
                    let entry = accs.entry(p.stream_index).or_insert_with(|| StreamAccumulator::new(p.stream_index, kind.clone(), fine_step));
                    entry.push(&p, opts.basis);
                }
            }
        }

        let status = child.wait().await.map_err(|e| CoreError::probe(e.to_string()))?;
        let stderr_lines = stderr_task.await.unwrap_or_default();
        if cancel.is_cancelled() { return Err(CoreError::cancelled()); }
        if !status.success() {
            return Err(CoreError::probe(format!(
                "ffprobe 包扫描异常退出（退出码 {:?}），未返回不完整曲线。错误摘要：{}",
                status.code(),
                tail_lines(&stderr_lines)
            )));
        }
        if accs.is_empty() {
            return Err(CoreError::probe("未扫描到任何视频或音频数据包，文件可能损坏或格式不受支持"));
        }

        let min_ts_val = min_ts.unwrap_or(0.0);
        let origin_fine_idx = (min_ts_val / fine_step).floor() as i64;
        let origin_sec = origin_fine_idx as f64 * fine_step;
        let packet_span_rel_end = accs.values().map(|a| a.fine.keys().next_back().map(|i| (*i - origin_fine_idx + 1) as f64 * a.fine_step).unwrap_or(0.0)).fold(0.0, f64::max);
        let container_rel_dur = metadata.container_duration_sec.unwrap_or(0.0);
        let duration_sec = container_rel_dur.max(packet_span_rel_end).max(fine_step);

        if let Some(cb) = &progress {
            cb(AnalysisProgress {
                job_id: job_id.clone(),
                file_path: metadata.file_path.clone(),
                phase: "done".into(),
                packets_processed: processed,
                current_time_sec: current_t,
                estimated_percent: Some(100.0),
                message: format!("完成：{} 个数据包已聚合", processed),
            });
        }

        let mut list: Vec<StreamAccumulator> = accs.into_values().collect();
        list.sort_by_key(|a| a.stream_index);
        Ok(AnalysisSession::from_accumulators(list, metadata.clone(), opts.basis, stderr_lines, origin_sec, duration_sec))
    }

    pub async fn analyze_frames(
        &self,
        metadata: &MediaMetadata,
        video_stream_index: usize,
        job_id: Option<String>,
        cancel: CancellationToken,
        progress: Option<AnalysisProgressCallback>,
    ) -> CoreResult<FrameAnalysisResult> {
        let rel_pos = metadata.video_streams.iter().position(|s| s.index == video_stream_index)
            .ok_or_else(|| CoreError::invalid(format!("视频流索引 {video_stream_index} 不存在")))?;
        let selector = format!("v:{rel_pos}");
        let job_id = job_id.unwrap_or_else(unique_stamp);

        let mut cmd = self.command();
        cmd.args([
            "-v", "error",
            "-select_streams", &selector,
            "-show_frames",
            "-show_entries", "frame=pts_time,best_effort_timestamp_time,pkt_size,pict_type,key_frame",
            "-of", "compact=p=0",
        ]).arg(&metadata.file_path);

        let mut child = cmd.spawn().map_err(|e| CoreError::probe(format!("无法启动帧扫描: {e}")))?;
        let stdout = child.stdout.take().ok_or_else(|| CoreError::probe("无法读取 ffprobe stdout"))?;
        let stderr = child.stderr.take().ok_or_else(|| CoreError::probe("无法读取 ffprobe stderr"))?;
        let stderr_task = drain_stderr(stderr);
        let mut lines = BufReader::new(stdout).lines();

        let mut times: Vec<f64> = Vec::new();
        let mut types: Vec<(String, u64, bool)> = Vec::new();
        let mut tick = tokio::time::interval(Duration::from_millis(200));
        tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
        let mut current_t = 0.0f64;

        loop {
            tokio::select! {
                biased;
                _ = cancel.cancelled() => {
                    let _ = child.start_kill();
                    let _ = child.wait().await;
                    stderr_task.abort();
                    return Err(CoreError::cancelled());
                }
                _ = tick.tick() => {
                    if let Some(cb) = &progress {
                        let est = metadata.container_duration_sec.filter(|d| *d > 0.0).map(|d| ((current_t / d) * 100.0).clamp(0.0, 99.5));
                        cb(AnalysisProgress {
                            job_id: job_id.clone(), file_path: metadata.file_path.clone(), phase: "frames".into(),
                            packets_processed: times.len() as u64, current_time_sec: current_t, estimated_percent: est,
                            message: format!("帧级扫描中 · 已读取 {} 帧", times.len()),
                        });
                    }
                }
                line_res = lines.next_line() => {
                    let line = match line_res {
                        Ok(Some(l)) => l,
                        Ok(None) => break,
                        Err(e) => { let _ = child.start_kill(); let _ = child.wait().await; return Err(CoreError::probe(e.to_string())); }
                    };
                    if line.trim().is_empty() { continue; }
                    let mut ts: Option<f64> = None;
                    let mut best_ts: Option<f64> = None;
                    let mut size = 0u64;
                    let mut ptype = "?".to_string();
                    let mut key = false;
                    for part in line.split('|') {
                        if let Some((k, v)) = part.split_once('=') {
                            match k {
                                "pts_time" if v != "N/A" => ts = v.parse::<f64>().ok(),
                                "best_effort_timestamp_time" if v != "N/A" => best_ts = v.parse::<f64>().ok(),
                                "pkt_size" if v != "N/A" => size = v.parse::<u64>().unwrap_or(0),
                                "pict_type" => ptype = v.to_string(),
                                "key_frame" => key = v == "1",
                                _ => {}
                            }
                        }
                    }
                    if let Some(t) = best_ts.or(ts).filter(|x| x.is_finite()) {
                        if t > current_t { current_t = t; }
                        times.push(t);
                        types.push((ptype, size, key));
                    }
                }
            }
        }

        let status = child.wait().await.map_err(|e| CoreError::probe(e.to_string()))?;
        let _ = stderr_task.await;
        if cancel.is_cancelled() { return Err(CoreError::cancelled()); }
        if !status.success() { return Err(CoreError::probe(format!("帧扫描 ffprobe 异常退出（退出码 {:?}）", status.code()))); }
        if times.is_empty() { return Err(CoreError::probe("帧扫描未返回任何有效视频帧")); }

        Ok(build_frame_analysis(video_stream_index, &times, &types))
    }
}

pub fn build_frame_analysis(stream_index: usize, times: &[f64], frames: &[(String, u64, bool)]) -> FrameAnalysisResult {
    let origin = times.first().copied().unwrap_or(0.0);
    let rel: Vec<f64> = times.iter().map(|t| (t - origin).max(0.0)).collect();
    let span = rel.last().copied().unwrap_or(0.0);
    let n = frames.len() as u64;

    let mut sec_counts: HashMap<i64, u64> = HashMap::new();
    for &t in &rel {
        *sec_counts.entry(t.floor() as i64).or_insert(0) += 1;
    }
    let mut keys: Vec<i64> = sec_counts.keys().copied().collect();
    keys.sort();
    let mut fps_buckets = Vec::new();
    if let (Some(&first), Some(&last)) = (keys.first(), keys.last()) {
        for s in first..=last {
            let count = sec_counts.get(&s).copied().unwrap_or(0);
            fps_buckets.push(FpsBucket { start: s as f64, end: s as f64 + 1.0, fps: count as f64, frame_count: count });
        }
    }

    let mut type_map: HashMap<String, (u64, u64)> = HashMap::new();
    let mut kf_ordinal_times: Vec<(usize, f64)> = Vec::new();
    for (i, (pt, size, key)) in frames.iter().enumerate() {
        let e = type_map.entry(pt.clone()).or_insert((0, 0));
        e.0 += 1;
        e.1 += *size;
        if *key { kf_ordinal_times.push((i, rel[i])); }
    }
    let mut type_stats: Vec<FrameTypeStat> = type_map.into_iter().map(|(ft, (c, b))| FrameTypeStat {
        frame_type: ft, count: c, total_bytes: b, avg_bytes: if c > 0 { b as f64 / c as f64 } else { 0.0 },
    }).collect();
    type_stats.sort_by(|a, b| a.frame_type.cmp(&b.frame_type));

    let mut gops = Vec::new();
    for (gi, (start_ord, ktime)) in kf_ordinal_times.iter().enumerate() {
        let next = kf_ordinal_times.get(gi + 1);
        let end_ord = next.map(|x| x.0).unwrap_or(frames.len());
        let end_time = next.map(|x| x.1).unwrap_or(span);
        gops.push(GopEntry {
            index: gi,
            keyframe_time_sec: (ktime * 1000.0).round() / 1000.0,
            end_sec: (end_time * 1000.0).round() / 1000.0,
            duration_sec: ((end_time - ktime).max(0.0) * 1000.0).round() / 1000.0,
            frame_count: end_ord.saturating_sub(*start_ord) as u64,
        });
    }
    let gop_durs: Vec<f64> = gops.iter().filter(|g| g.duration_sec > 0.0).map(|g| g.duration_sec).collect();
    let avg_gop_sec = if !gop_durs.is_empty() { Some(gop_durs.iter().sum::<f64>() / gop_durs.len() as f64) } else { None };
    let min_gop_sec = gop_durs.iter().cloned().fold(None, |m: Option<f64>, x| Some(m.map(|v| v.min(x)).unwrap_or(x)));
    let max_gop_sec = gop_durs.iter().cloned().fold(None, |m: Option<f64>, x| Some(m.map(|v| v.max(x)).unwrap_or(x)));
    let avg_fps = if span > 0.0 && n > 1 { Some((n - 1) as f64 / span) } else { None };
    let avg_gop_frames = if gops.len() > 1 { Some((n as f64) / gops.len() as f64) } else { None };

    FrameAnalysisResult {
        stream_index,
        frame_count: n,
        keyframe_count: kf_ordinal_times.len() as u64,
        decoded_span_sec: (span * 1000.0).round() / 1000.0,
        avg_fps: avg_fps.map(|v| (v * 1000.0).round() / 1000.0),
        fps_buckets,
        type_stats,
        gops,
        avg_gop_frames: avg_gop_frames.map(|v| (v * 100.0).round() / 100.0),
        avg_gop_sec: avg_gop_sec.map(|v| (v * 1000.0).round() / 1000.0),
        min_gop_sec: min_gop_sec.map(|v| (v * 1000.0).round() / 1000.0),
        max_gop_sec: max_gop_sec.map(|v| (v * 1000.0).round() / 1000.0),
    }
}

fn drain_stderr(stderr: ChildStderr) -> tokio::task::JoinHandle<Vec<String>> {
    tokio::spawn(async move {
        let mut out: VecDeque<String> = VecDeque::new();
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let trimmed = line.trim();
            if trimmed.is_empty() { continue; }
            if out.len() >= 40 { out.pop_front(); }
            out.push_back(trimmed.to_string());
        }
        out.into_iter().collect()
    })
}

fn tail_lines(lines: &[String]) -> String {
    if lines.is_empty() { return "无 stderr 输出".into(); }
    let start = lines.len().saturating_sub(6);
    lines[start..].join(" | ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_analysis_gop_and_types() {
        // 6 frames: I B B P B P, second keyframe at frame 4.
        let times = vec![0.0, 0.033, 0.067, 0.1, 0.4, 0.433];
        let frames = vec![
            ("I".into(), 5000, true),
            ("B".into(), 800, false),
            ("B".into(), 700, false),
            ("P".into(), 2000, false),
            ("I".into(), 4500, true),
            ("B".into(), 600, false),
        ];
        let r = build_frame_analysis(0, &times, &frames);
        assert_eq!(r.frame_count, 6);
        assert_eq!(r.keyframe_count, 2);
        assert_eq!(r.gops.len(), 2);
        assert_eq!(r.gops[0].frame_count, 4);
        assert_eq!(r.gops[1].frame_count, 2);
        let tstat = r.type_stats.iter().find(|t| t.frame_type == "I").unwrap();
        assert_eq!(tstat.count, 2);
        assert_eq!(tstat.avg_bytes, 4750.0);
    }
}
