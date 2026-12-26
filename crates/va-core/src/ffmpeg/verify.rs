use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio_util::sync::CancellationToken;

use super::archive::{new_verified_token, VerifiedArchive};
use crate::error::{CoreError, CoreResult};
use crate::util::{configure_no_window, unique_stamp};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegRuntimeInfo {
    pub version_string: String,
    pub short_version: String,
    pub license_line: String,
    pub configuration: String,
    pub ffprobe_version_string: String,
    pub basic_decode_test_passed: bool,
    pub ffprobe_test_passed: bool,
    pub verified_at_unix: u64,
}

pub fn verify_sha256_blocking(
    archive: &Path,
    expected_hex: &str,
    cancel: CancellationToken,
    progress: Option<Arc<dyn Fn(u64, u64) + Send + Sync>>,
) -> CoreResult<VerifiedArchive> {
    use std::io::Read;
    let expected = expected_hex.trim().to_ascii_lowercase();
    if expected.len() != 64 || !expected.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(CoreError::invalid("期望的 SHA256 不是合法的 64 位十六进制字符串"));
    }
    let size = std::fs::metadata(archive)?.len();
    let mut file = std::fs::File::open(archive)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 128 * 1024];
    let mut done = 0u64;
    let mut last_emit = Instant::now();
    loop {
        if cancel.is_cancelled() { return Err(CoreError::cancelled()); }
        let n = file.read(&mut buf)?;
        if n == 0 { break; }
        hasher.update(&buf[..n]);
        done += n as u64;
        if last_emit.elapsed().as_millis() >= 80 {
            if let Some(cb) = &progress { cb(done, size); }
            last_emit = Instant::now();
        }
    }
    if let Some(cb) = &progress { cb(size, size); }
    let actual = hex::encode(hasher.finalize());
    if actual != expected {
        return Err(CoreError::checksum(&expected, &actual));
    }
    Ok(new_verified_token(archive.to_path_buf(), actual, size))
}

fn build_wav_bytes() -> Vec<u8> {
    let sample_rate: u32 = 8000;
    let duration_ms = 250u32;
    let samples = sample_rate * duration_ms / 1000;
    let data_len = samples * 2;
    let mut out = Vec::with_capacity(44 + data_len as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for i in 0..samples {
        let t = i as f64 / sample_rate as f64;
        let v = (2.0 * std::f64::consts::PI * 440.0 * t).sin() * 0.35;
        let s = (v * i16::MAX as f64) as i16;
        out.extend_from_slice(&s.to_le_bytes());
    }
    out
}

async fn run_binary_output(bin: &Path, args: &[&str], timeout_secs: u64) -> CoreResult<std::process::Output> {
    let mut last_err: Option<CoreError> = None;
    for attempt in 1..=3u32 {
        let mut cmd = tokio::process::Command::new(bin);
        cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        configure_no_window(&mut cmd);
        let fut = cmd.output();
        let res = tokio::time::timeout(Duration::from_secs(timeout_secs), fut)
            .await
            .map_err(|_| CoreError::new("SELFTEST_TIMEOUT", format!("{} 执行超时（第 {attempt} 次）", bin.display())))
            .and_then(|r| r.map_err(|e| CoreError::new("SELFTEST_IO", format!("无法执行 {}: {e}", bin.display()))));
        match res {
            Ok(out) => return Ok(out),
            Err(e) => {
                last_err = Some(e);
                if attempt < 3 { tokio::time::sleep(Duration::from_millis(400 * attempt as u64)).await; }
            }
        }
    }
    Err(last_err.unwrap_or_else(|| CoreError::new("SELFTEST_FAILED", "二进制自检执行失败")))
}

pub async fn self_test_runtime(bin_dir: &Path) -> CoreResult<FfmpegRuntimeInfo> {
    let ffmpeg = bin_dir.join("ffmpeg.exe");
    let ffprobe = bin_dir.join("ffprobe.exe");
    for f in [&ffmpeg, &ffprobe] {
        let m = std::fs::metadata(f).map_err(|_| CoreError::new("SELFTEST_MISSING", format!("缺少必需文件 {}", f.display())))?;
        if !m.is_file() || m.len() < 1_000_000 {
            return Err(CoreError::security(format!("二进制文件异常过小，拒绝执行: {}", f.display())));
        }
    }

    struct TempDirGuard(std::path::PathBuf);
    impl Drop for TempDirGuard {
        fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); }
    }

    let fver = run_binary_output(&ffmpeg, &["-version"], 30).await?;
    if !fver.status.success() {
        let se = String::from_utf8_lossy(&fver.stderr);
        return Err(CoreError::new("SELFTEST_FAILED", format!("ffmpeg -version 退出非零（{:?}）：{}", fver.status.code(), se.chars().take(300).collect::<String>())));
    }
    let fver_txt = String::from_utf8_lossy(&fver.stdout).to_string();
    let mut f_lines = fver_txt.lines();

    let pver = run_binary_output(&ffprobe, &["-version"], 30).await?;
    if !pver.status.success() {
        let se = String::from_utf8_lossy(&pver.stderr);
        return Err(CoreError::new("SELFTEST_FAILED", format!("ffprobe -version 退出非零（{:?}）：{}", pver.status.code(), se.chars().take(300).collect::<String>())));
    }
    let pver_txt = String::from_utf8_lossy(&pver.stdout).to_string();

    let mut version_string = f_lines.next().unwrap_or("").to_string();
    let mut license_line = String::new();
    let mut configuration = String::new();
    for line in &fver_txt.lines().collect::<Vec<_>>()[..fver_txt.lines().count().min(30)] {
        if line.starts_with("ffmpeg version ") { version_string = line.to_string(); }
        if line.to_lowercase().contains("gnu general public license") || line.to_lowercase().contains("gnu lesser general") {
            license_line = line.trim().to_string();
        }
        if line.trim_start().starts_with("configuration:") { configuration = line.trim().to_string(); }
    }

    // Basic media decode & probe test on generated WAV inside bin_dir's parent-owned temp folder.
    let selftest_dir = bin_dir.parent().unwrap_or(bin_dir).join(format!("selftest-{}", unique_stamp()));
    std::fs::create_dir_all(&selftest_dir)?;
    let _selftest_guard = TempDirGuard(selftest_dir.clone());
    let wav_path = selftest_dir.join("input.wav");
    std::fs::write(&wav_path, build_wav_bytes())?;

    let mut dec_out_opt = None;
    for attempt in 1..=3u32 {
        let mut dec_cmd = tokio::process::Command::new(&ffmpeg);
        dec_cmd.arg("-v").arg("error").arg("-i").arg(&wav_path).arg("-f").arg("null").arg("-")
            .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        configure_no_window(&mut dec_cmd);
        match tokio::time::timeout(Duration::from_secs(30), dec_cmd.output()).await {
            Ok(Ok(out)) if out.status.success() => { dec_out_opt = Some(out); break; }
            Ok(Ok(out)) => {
                let e = CoreError::new("SELFTEST_FAILED", format!("ffmpeg 解码退出非零：{}", String::from_utf8_lossy(&out.stderr).chars().take(300).collect::<String>()));
                if attempt == 3 { return Err(e); }
            }
            Ok(Err(e)) => {
                if attempt == 3 { return Err(CoreError::new("SELFTEST_FAILED", format!("ffmpeg 解码自检启动失败: {e}"))); }
            }
            Err(_) => {
                if attempt == 3 { return Err(CoreError::new("SELFTEST_TIMEOUT", "ffmpeg 解码自检超时（已重试 3 次）")); }
            }
        }
        tokio::time::sleep(Duration::from_millis(500 * attempt as u64)).await;
    }
    let dec_out = dec_out_opt.expect("decode out present when success");
    let basic_decode_test_passed = dec_out.status.success();

    let probe_out = run_binary_output(&ffprobe, &["-v", "error", "-show_format", "-show_streams", "-of", "json", &wav_path.to_string_lossy()], 30).await?;
    let probe_json_ok = probe_out.status.success()
        && serde_json::from_slice::<serde_json::Value>(&probe_out.stdout).ok()
            .and_then(|v| v.get("streams").and_then(|s| s.as_array()).map(|a| !a.is_empty())).unwrap_or(false);

    if !basic_decode_test_passed || !probe_json_ok {
        let err_txt = String::from_utf8_lossy(&dec_out.stderr).to_string();
        return Err(CoreError::new("SELFTEST_FAILED", format!("FFmpeg 基本功能自检失败（解码成功={basic_decode_test_passed}，ffprobe 探测成功={probe_json_ok}）：{err_txt}")));
    }

    Ok(FfmpegRuntimeInfo {
        short_version: extract_short_version(&version_string),
        version_string,
        license_line: if license_line.is_empty() { "GPLv3 (见构建页与包内许可证)" .to_string() } else { license_line },
        configuration,
        ffprobe_version_string: pver_txt.lines().next().unwrap_or("").to_string(),
        basic_decode_test_passed,
        ffprobe_test_passed: probe_json_ok,
        verified_at_unix: crate::util::now_unix_secs(),
    })
}

fn extract_short_version(line: &str) -> String {
    line.strip_prefix("ffmpeg version ").unwrap_or(line).split_whitespace().next().unwrap_or("unknown").to_string()
}
