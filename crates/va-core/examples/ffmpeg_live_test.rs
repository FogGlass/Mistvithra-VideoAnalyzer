use std::sync::{Arc, Mutex};
use std::time::Instant;
use va_core::ffmpeg::FfmpegManager;
use va_core::paths::AppPaths;

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    let root = args.get(1).cloned().expect("usage: ffmpeg_live_test <E-drive data root dir> [--resume] [--direct]");
    let resume = args.iter().any(|a| a == "--resume");
    let direct = args.iter().any(|a| a == "--direct");
    let norm = root.replace('/', "\\").to_uppercase();
    assert!(norm.starts_with("E:\\"), "SAFETY: ffmpeg_live_test only allows an E:\\ data directory, got {root}");

    let paths = AppPaths::new(&root);
    paths.ensure().expect("create app data dirs");
    let mgr = FfmpegManager::new(paths);

    if !mgr.status().installed {
        println!("[live-ffmpeg] Starting REAL download of FFmpeg Release Full Static (resume={resume}, direct={direct}) ...");
        let last_emit = Arc::new(Mutex::new(Instant::now() - std::time::Duration::from_secs(10)));
        let last_stage = Arc::new(Mutex::new(String::new()));
        let le = last_emit.clone();
        let ls = last_stage.clone();
        let cb = Arc::new(move |p: va_core::ffmpeg::FfmpegProgress| {
            let mut t = le.lock().unwrap();
            let mut st = ls.lock().unwrap();
            let important = p.stage != "downloading" || (p.message.contains("续传") || p.message.contains("重试"));
            if t.elapsed().as_millis() >= 5000 || *st != p.stage || p.stage == "completed" || p.stage == "failed" || important {
                let pct = p.percent.map(|v| format!("{v:.1}%")).unwrap_or_else(|| "indeterminate".into());
                println!(
                    "[ffmpeg {:>12}] pct={pct} downloaded={:.2}MB total={:?} speed={:.3}MB/s sha256={} exBytes={} msg={} err={:?}",
                    p.stage, p.downloaded_bytes as f64 / 1e6, p.total_bytes, p.speed_bps / 1e6, p.sha256_status, p.extracted_bytes, p.message, p.error
                );
                *t = Instant::now();
                *st = p.stage.clone();
            }
        });
        let status = mgr.install_or_update_with_options(cb, tokio_util::sync::CancellationToken::new(), !resume, direct).await.expect("FFmpeg live install must succeed");
        assert!(status.installed && status.verified_ok && status.self_test_passed);
        println!("[live-ffmpeg] STATUS OK: version={:?} license={:?}", status.version, status.license);
    } else {
        println!("[live-ffmpeg] FFmpeg already installed and verified in this data dir; checking binary hashes...");
    }

    let vp = mgr.resolve_verified_paths().await.expect("resolve verified managed FFmpeg binaries");
    println!("[live-ffmpeg] VERIFIED PATHS: version={} ffmpeg={} ffprobe={}", vp.version, vp.ffmpeg_exe.display(), vp.ffprobe_exe.display());
}
