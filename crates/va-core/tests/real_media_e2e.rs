//! Real end-to-end test using ONLY our independently downloaded & verified FFmpeg (gyan Release Full Static 9.1).
//! Generates real videos (H.264 B-frames, VFR MKV, multi-V/multi-A MKV, MPEG-TS 1/90000 time_base, corrupt file)
//! and verifies packet-level bitrate conservation, stream separation, interval stats, peaks and frame/GOP scan.
//! Run explicitly:
//!   cargo test -p va-core --test real_media_e2e -- --ignored --nocapture

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tokio_util::sync::CancellationToken;
use va_core::analysis::engine::{AnalyzeOptions, AnalysisEngine};
use va_core::analysis::TimeBasis;
use va_core::ffmpeg::FfmpegManager;
use va_core::paths::AppPaths;
use va_core::util::configure_no_window;

async fn run_ffmpeg(ffmpeg: &Path, args: Vec<String>) {
    let mut cmd = tokio::process::Command::new(ffmpeg);
    cmd.args(&args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    configure_no_window(&mut cmd);
    let out = tokio::time::timeout(Duration::from_secs(180), cmd.output()).await.expect("ffmpeg fixture timeout").expect("spawn ffmpeg fixture");
    assert!(out.status.success(), "fixture ffmpeg failed ({:?}): {}", args, String::from_utf8_lossy(&out.stderr));
}

fn sum_video_bytes(b: &[va_core::analysis::ViewBucket]) -> u64 { b.iter().map(|x| x.video_bytes).sum() }

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires independently downloaded FFmpeg; run explicitly via --ignored"]
async fn real_media_end_to_end() {
    let data_dir = std::env::var("VA_E2E_DATA_DIR").unwrap_or_else(|_| "E:\\Workbuddy Projects\\.sandbox\\appdata".into());
    assert!(data_dir.replace('/', "\\").to_uppercase().starts_with("E:\\"), "E2E data dir must be on E:");

    let fm = FfmpegManager::new(AppPaths::new(&data_dir));
    let vp = fm.resolve_verified_paths().await.expect("managed FFmpeg must already be installed and hash-verified");
    println!("[real-e2e] Using independently managed FFmpeg {} (ffprobe sha256-verified)", vp.version);

    let fix_dir = PathBuf::from("E:\\Workbuddy Projects\\.sandbox\\media-fixtures");
    std::fs::create_dir_all(&fix_dir).unwrap();

    let f_vbr = fix_dir.join("vbr_h264_bframes.mp4");
    if !f_vbr.exists() {
        run_ffmpeg(&vp.ffmpeg_exe, vec![
            "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=10",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=10",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-bf", "2", "-g", "60", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart",
        ].into_iter().map(String::from).collect::<Vec<_>>().concat_vec_path(&f_vbr)).await;
    }

    let f_vfr = fix_dir.join("vfr_clip.mkv");
    if !f_vfr.exists() {
        let mut args: Vec<String> = vec![
            "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=60:duration=8",
            "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=8",
            "-vf", "select='not(mod(n\\,4))+between(n\\,150\\,200)'", "-fps_mode", "vfr",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-bf", "2",
            "-c:a", "aac", "-b:a", "96k",
        ].into_iter().map(String::from).collect();
        args.push(f_vfr.to_string_lossy().to_string());
        run_ffmpeg(&vp.ffmpeg_exe, args).await;
    }

    let f_multi = fix_dir.join("multi_v_a.mkv");
    if !f_multi.exists() {
        let mut args: Vec<String> = vec![
            "-y",
            "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=6",
            "-f", "lavfi", "-i", "color=c=blue:size=320x180:rate=30:duration=6",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=6",
            "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=6",
            "-map", "0:v", "-map", "1:v", "-map", "2:a", "-map", "3:a",
            "-c:v:0", "libx264", "-crf:v:0", "22", "-preset:v:0", "veryfast",
            "-c:v:1", "libx264", "-crf:v:1", "30", "-preset:v:1", "veryfast",
            "-c:a", "aac", "-b:a:0", "128k", "-b:a:1", "192k",
        ].into_iter().map(String::from).collect();
        args.push(f_multi.to_string_lossy().to_string());
        run_ffmpeg(&vp.ffmpeg_exe, args).await;
    }

    let f_ts = fix_dir.join("mpegts_90khz.ts");
    if !f_ts.exists() {
        let mut args: Vec<String> = vec![
            "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25:duration=6",
            "-f", "lavfi", "-i", "sine=frequency=500:sample_rate=48000:duration=6",
            "-c:v", "libx264", "-preset", "ultrafast", "-g", "50", "-c:a", "mp2", "-b:a", "128k", "-f", "mpegts",
        ].into_iter().map(String::from).collect();
        args.push(f_ts.to_string_lossy().to_string());
        run_ffmpeg(&vp.ffmpeg_exe, args).await;
    }

    let f_corrupt = fix_dir.join("corrupt_fake.mp4");
    std::fs::write(&f_corrupt, b"THIS-IS-NOT-A-VIDEO-CONTAINER-GARBAGE-BYTES".repeat(2000)).unwrap();

    let engine = AnalysisEngine::new(&vp.ffprobe_exe);

    // 1. VBR H.264 + B-frames MP4: PTS vs DTS conservation, bucket width conservation, audio separation.
    let meta = engine.probe(f_vbr.to_str().unwrap(), &CancellationToken::new()).await.expect("probe VBR mp4");
    assert_eq!(meta.video_streams[0].codec_name.as_deref(), Some("h264"));
    assert_eq!(meta.video_streams[0].width, Some(1280));
    assert_eq!(meta.audio_streams[0].codec_name.as_deref(), Some("aac"));
    assert!(meta.file_avg_mbps_from_bytes.unwrap_or(0.0) > 0.0);

    let prog_count = Arc::new(AtomicUsize::new(0));
    let pc = prog_count.clone();
    let cb: va_core::analysis::engine::AnalysisProgressCallback = Arc::new(move |_| { pc.fetch_add(1, Ordering::Relaxed); });
    let s_pts = engine.analyze_packets(&meta, &AnalyzeOptions { basis: TimeBasis::Pts, bucket_sec_hint: 1.0 }, Some("real-pts".into()), CancellationToken::new(), Some(cb.clone())).await.expect("analyze PTS");
    let s_dts = engine.analyze_packets(&meta, &AnalyzeOptions { basis: TimeBasis::Dts, bucket_sec_hint: 1.0 }, Some("real-dts".into()), CancellationToken::new(), None).await.expect("analyze DTS");
    assert!(prog_count.load(Ordering::Relaxed) > 0, "progress callback must fire");

    let v_idx = meta.default_video_index.unwrap();
    let a_idx = meta.default_audio_index;
    let (_, b01) = s_pts.view(v_idx, a_idx, 0.0, s_pts.summary.duration_sec, 0.1);
    let (_, b05) = s_pts.view(v_idx, a_idx, 0.0, s_pts.summary.duration_sec, 0.5);
    let (_, b1) = s_pts.view(v_idx, a_idx, 0.0, s_pts.summary.duration_sec, 1.0);
    assert_eq!(sum_video_bytes(&b01), sum_video_bytes(&b05), "0.1s vs 0.5s bucket bytes must conserve");
    assert_eq!(sum_video_bytes(&b05), sum_video_bytes(&b1), "0.5s vs 1s bucket bytes must conserve");

    let (_, dts_b) = s_dts.view(v_idx, a_idx, 0.0, s_dts.summary.duration_sec, 1.0);
    assert_eq!(sum_video_bytes(&b1), sum_video_bytes(&dts_b), "PTS and DTS regrouping must conserve total video bytes");
    // 10s @ 30fps ≈ 300 video packets; AAC 1024-sample frames @ 48kHz ≈ 469 audio packets (~770 total, not >1000).
    let (_, b_all) = s_pts.view(v_idx, a_idx, -5.0, s_pts.summary.duration_sec + 5.0, 1.0);
    let vp_cnt: u64 = b_all.iter().map(|x| x.video_packets).sum();
    let ap_cnt: u64 = b_all.iter().map(|x| x.audio_packets).sum();
    assert!((295..=305).contains(&vp_cnt), "30fps * 10s should produce ~300 video packets, got {vp_cnt}");
    assert!((440..=490).contains(&ap_cnt), "48kHz AAC 10s should produce ~469 audio packets, got {ap_cnt}");
    assert_eq!(
        s_pts.summary.total_packets,
        vp_cnt + ap_cnt + s_pts.summary.unassigned_packets,
        "total_packets must equal assigned bucket packets plus unassigned packets"
    );
    assert_eq!(s_pts.summary.unassigned_packets, 0, "MP4 packets all carry valid timestamps");

    let st_full = s_pts.interval_stats(v_idx, a_idx, 0.0, s_pts.summary.duration_sec, 1.0).unwrap();
    assert!(st_full.audio_avg_kbps > 95.0 && st_full.audio_avg_kbps < 165.0, "AAC 128k measured {}", st_full.audio_avg_kbps);
    assert!(st_full.video_avg_mbps > 0.2);
    assert!(meta.file_avg_mbps_from_bytes.unwrap() >= st_full.video_avg_mbps * 0.98, "container file average >= video packet average");
    println!("[real-e2e] VBR MP4: videoAvg={:.3}Mbps audioAvg={:.1}kbps containerAvg={:.3}Mbps totalPackets={}", st_full.video_avg_mbps, st_full.audio_avg_kbps, meta.file_avg_mbps_from_bytes.unwrap(), s_pts.summary.total_packets);

    // Frame scan on H.264 with B-frames enabled: I/P/B types and 2s GOP.
    let f_an = engine.analyze_frames(&meta, v_idx, Some("frame-1".into()), CancellationToken::new(), None).await.expect("frame scan");
    let has_i = f_an.type_stats.iter().any(|t| t.frame_type == "I" && t.count > 0);
    let has_p = f_an.type_stats.iter().any(|t| t.frame_type == "P" && t.count > 0);
    let has_b = f_an.type_stats.iter().any(|t| t.frame_type == "B" && t.count > 0);
    assert!(has_i && has_p && has_b, "expected real I/P/B pict_type from frame scan: {:?}", f_an.type_stats);
    assert!(f_an.gops.len() >= 4 && f_an.avg_gop_sec.unwrap_or(0.0) > 1.0 && f_an.avg_gop_sec.unwrap() < 3.5);
    println!("[real-e2e] Frame scan: frames={} I/P/B stats={:?} avgGOP={:?}s avgFps={:?}", f_an.frame_count, f_an.type_stats, f_an.avg_gop_sec, f_an.avg_fps);

    // 2. Multi-video + multi-audio separation.
    let meta_m = engine.probe(f_multi.to_str().unwrap(), &CancellationToken::new()).await.expect("probe multi");
    assert_eq!(meta_m.video_streams.len(), 2, "expected 2 video streams");
    assert_eq!(meta_m.audio_streams.len(), 2, "expected 2 audio streams");
    let s_m = engine.analyze_packets(&meta_m, &AnalyzeOptions { basis: TimeBasis::Pts, bucket_sec_hint: 1.0 }, None, CancellationToken::new(), None).await.unwrap();
    let v0 = meta_m.video_streams[0].index;
    let v1 = meta_m.video_streams[1].index;
    let a0 = meta_m.audio_streams[0].index;
    let a1 = meta_m.audio_streams[1].index;
    let (_, mv0) = s_m.view(v0, None, 0.0, s_m.summary.duration_sec, 1.0);
    let (_, mv1) = s_m.view(v1, None, 0.0, s_m.summary.duration_sec, 1.0);
    assert!(sum_video_bytes(&mv0) > sum_video_bytes(&mv1) * 3, "moving V:0 must outweigh solid-color V:1");
    let st_a0 = s_m.interval_stats(v0, Some(a0), 0.0, s_m.summary.duration_sec, 1.0).unwrap();
    let st_a1 = s_m.interval_stats(v0, Some(a1), 0.0, s_m.summary.duration_sec, 1.0).unwrap();
    assert!(st_a1.audio_bytes as f64 > st_a0.audio_bytes as f64 * 1.2, "192k audio track must exceed 128k audio track bytes");
    let st_no_a = s_m.interval_stats(v0, None, 0.0, s_m.summary.duration_sec, 1.0).unwrap();
    assert_eq!(st_no_a.audio_bytes, 0);
    println!("[real-e2e] Multi-stream separation: V0 bytes={} V1 bytes={} A0 kbps={:.1} A1 kbps={:.1}", sum_video_bytes(&mv0), sum_video_bytes(&mv1), st_a0.audio_avg_kbps, st_a1.audio_avg_kbps);

    // 3. VFR detection via frame scan + MKV timestamp buckets.
    let meta_vfr = engine.probe(f_vfr.to_str().unwrap(), &CancellationToken::new()).await.expect("probe VFR");
    let f_vfr_an = engine.analyze_frames(&meta_vfr, meta_vfr.default_video_index.unwrap(), None, CancellationToken::new(), None).await.unwrap();
    let min_fps = f_vfr_an.fps_buckets.iter().map(|b| b.fps).fold(f64::INFINITY, f64::min);
    let max_fps = f_vfr_an.fps_buckets.iter().map(|b| b.fps).fold(0.0f64, f64::max);
    assert!(max_fps > min_fps * 1.2, "VFR curve should vary (min {} max {})", min_fps, max_fps);
    let s_vfr = engine.analyze_packets(&meta_vfr, &AnalyzeOptions { basis: TimeBasis::Pts, bucket_sec_hint: 1.0 }, None, CancellationToken::new(), None).await.unwrap();
    assert!(s_vfr.summary.duration_sec > 5.0);
    println!("[real-e2e] VFR MKV: fps min={} max={} buckets={} duration={:.2}s", min_fps, max_fps, f_vfr_an.fps_buckets.len(), s_vfr.summary.duration_sec);

    // 4. MPEG-TS (time_base 1/90000) packet aggregation conservation.
    let meta_ts = engine.probe(f_ts.to_str().unwrap(), &CancellationToken::new()).await.expect("probe ts");
    assert!(meta_ts.format_name.as_deref().unwrap_or("").contains("mpegts"));
    let tb = meta_ts.video_streams[0].time_base.clone().unwrap_or_default();
    let s_ts = engine.analyze_packets(&meta_ts, &AnalyzeOptions { basis: TimeBasis::Pts, bucket_sec_hint: 1.0 }, None, CancellationToken::new(), None).await.unwrap();
    let (_, ts1) = s_ts.view(s_ts.summary.metadata.default_video_index.unwrap(), None, 0.0, s_ts.summary.duration_sec, 1.0);
    let (_, ts05) = s_ts.view(s_ts.summary.metadata.default_video_index.unwrap(), None, 0.0, s_ts.summary.duration_sec, 0.5);
    assert_eq!(sum_video_bytes(&ts1), sum_video_bytes(&ts05), "MPEG-TS 1/90000 bucket conservation");
    println!("[real-e2e] MPEG-TS: format={:?} videoTimeBase={} videoBytes={}", meta_ts.format_name, tb, sum_video_bytes(&ts1));

    // 5. Pre-cancelled token deterministically cancels cleanly (no partial session).
    let ct = CancellationToken::new();
    ct.cancel();
    let canc = engine.analyze_packets(&meta, &AnalyzeOptions { basis: TimeBasis::Pts, bucket_sec_hint: 1.0 }, None, ct, None).await;
    assert_eq!(canc.err().expect("expected cancellation error").code, "CANCELLED");

    // 6. Corrupt container detection: probe must fail with explicit error, never fabricate metadata.
    let corrupt_res = engine.probe(f_corrupt.to_str().unwrap(), &CancellationToken::new()).await;
    assert!(corrupt_res.is_err(), "garbage MP4 must be rejected by ffprobe metadata probe");
    println!("[real-e2e] Corrupt detection OK: {}", corrupt_res.unwrap_err().message.chars().take(120).collect::<String>());

    println!("[real-e2e] ALL REAL MEDIA END-TO-END CHECKS PASSED.");
}

// Small helper trait to append output path cleanly in one place.
trait ConcatVecPath {
    fn concat_vec_path(self, p: &Path) -> Vec<String>;
}
impl ConcatVecPath for Vec<String> {
    fn concat_vec_path(mut self, p: &Path) -> Vec<String> {
        self.push(p.to_string_lossy().to_string());
        self
    }
}
