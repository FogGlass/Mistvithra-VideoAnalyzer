//! Real regression test for FFmpeg local verified archive reuse + mid-file live byte progress + clean staging.
//! Usage: cargo run -p va-core --example ffmpeg_local_reuse_test -- <test_data_dir_on_E> <existing_verified_7z>
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;
use va_core::ffmpeg::{FfmpegManager, FfmpegProgress};
use va_core::paths::AppPaths;

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    let test_data = PathBuf::from(args.get(1).expect("test_data_dir_on_E"));
    let src_7z = PathBuf::from(args.get(2).expect("existing_verified_7z"));
    assert!(test_data.to_string_lossy().replace('/', "\\").to_uppercase().starts_with("E:\\"), "test dir must be on E:");
    let test_data_str = test_data.to_string_lossy().to_string();
    assert!(test_data_str.contains(".sandbox"), "refuse to touch non-sandbox data dirs: {}", test_data_str);

    if test_data.exists() { std::fs::remove_dir_all(&test_data).unwrap(); }
    let dl = test_data.join("ffmpeg").join("downloads");
    std::fs::create_dir_all(&dl).unwrap();
    std::fs::copy(&src_7z, dl.join("ffmpeg-release-full-9.1.7z")).unwrap();
    println!("[reuse-test] Seeded local .7z (75MB) into fresh sandbox: {}", dl.display());

    let fake_stale = test_data.join("ffmpeg").join("staging").join("extract-stale-leftover");
    std::fs::create_dir_all(&fake_stale).unwrap();
    std::fs::write(fake_stale.join("garbage.bin"), vec![0u8; 1024 * 1024]).unwrap();

    let mgr = FfmpegManager::new(AppPaths::new(&test_data));
    // (millis_since_start, stage, downloaded, extracted_bytes, files_extracted, percent)
    let t0 = Instant::now();
    let events: Arc<Mutex<Vec<(f64, String, u64, u64, u64, Option<f64>)>>> = Arc::new(Mutex::new(Vec::new()));
    let events_cb = events.clone();
    let cb = Arc::new(move |p: FfmpegProgress| {
        if let Ok(mut v) = events_cb.lock() {
            v.push((t0.elapsed().as_secs_f64(), p.stage, p.downloaded_bytes, p.extracted_bytes, p.files_extracted, p.percent));
        }
    });

    let res = mgr.install_or_update_with_options(cb, CancellationToken::new(), false, false).await;
    let elapsed = t0.elapsed().as_secs_f64();
    let st = match res {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[reuse-test] FAILED code={} msg={}", e.code, e.message);
            std::process::exit(1);
        }
    };
    println!("[reuse-test] Finished in {:.1}s: installed={} verified={} selfTest={} version={}", elapsed, st.installed, st.verified_ok, st.self_test_passed, st.version.clone().unwrap_or_default());
    assert!(st.installed && st.verified_ok && st.self_test_passed);

    let evs = events.lock().unwrap();
    let dl_count = evs.iter().filter(|e| e.1 == "downloading").count();
    assert_eq!(dl_count, 0, "Local SHA256-verified archive must skip download entirely (got {dl_count} downloading events)");

    let ex_evs: Vec<_> = evs.iter().filter(|e| e.1 == "extracting").collect();
    assert!(!ex_evs.is_empty(), "must emit extracting events");
    let mid_file_events = ex_evs.iter().filter(|e| e.4 == 42 && e.3 > 13_000_000).count();
    assert!(mid_file_events > 10, "expected live byte updates during 230MB exe decompression while files=42, got {mid_file_events}");

    // Real stall check: between first extracting event and last extracting event, no two consecutive events with
    // *changing* extracted_bytes should be more than 15s apart (bytes grow steadily throughout the big exe decode).
    let changing: Vec<(f64, u64)> = ex_evs.iter().map(|e| (e.0, e.3)).collect();
    let mut prev_b = changing[0].1;
    let mut prev_t = changing[0].0;
    let mut max_stall = 0.0f64;
    for &(t, b) in &changing {
        if b != prev_b {
            let gap = t - prev_t;
            if gap > max_stall { max_stall = gap; }
            prev_b = b;
            prev_t = t;
        }
    }
    let total_ex_span = changing.last().unwrap().0 - changing.first().unwrap().0;
    println!("[reuse-test] Extraction progress span {:.1}s, max stall between byte increases {:.2}s, total progress events {}", total_ex_span, max_stall, ex_evs.len());
    assert!(max_stall < 15.0, "byte counter froze for too long ({max_stall:.1}s) during extraction");

    let pct_seen: Vec<f64> = ex_evs.iter().filter_map(|e| e.5).collect();
    assert!(pct_seen.iter().any(|p| *p > 5.0 && *p < 90.0), "expected real intermediate percent values");
    let last_pct = ex_evs.last().and_then(|e| e.5).unwrap_or(0.0);
    assert!(last_pct >= 99.0, "final extracting percent should reach ~100, got {last_pct}");
    drop(evs);

    let st_dir = test_data.join("ffmpeg").join("staging");
    let remaining: Vec<_> = std::fs::read_dir(&st_dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
    assert!(remaining.is_empty(), "staging directory must be completely empty after install, found: {:?}", remaining);
    assert!(!fake_stale.exists(), "seeded stale extract-* directory must be removed");

    let vp = mgr.resolve_verified_paths().await.expect("resolve_verified_paths after install");
    assert_eq!(vp.version, "9.1");

    println!("[reuse-test] ALL ASSERTIONS PASSED (local reuse no re-download, mid-file live bytes, real percent, zero staging leftovers).");
    std::fs::remove_dir_all(&test_data).unwrap();
    let _ = Duration::from_secs(1);
}
