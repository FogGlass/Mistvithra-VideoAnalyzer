use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex as TokioMutex;
use tokio_util::sync::CancellationToken;

use super::archive::{extract_archive_guarded, VerifiedArchive};
use super::source::{resolve_latest_release, streaming_http_client, FfmpegRelease};
use super::verify::{self_test_runtime, verify_sha256_blocking, FfmpegRuntimeInfo};
use crate::error::{CoreError, CoreResult};
use crate::paths::AppPaths;
use crate::util::{atomic_write_bytes, sha256_file_sync, unique_stamp};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegProgress {
    pub stage: String,
    pub version: Option<String>,
    pub archive_name: Option<String>,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub speed_bps: f64,
    pub percent: Option<f64>,
    pub sha256_status: String,
    pub extracted_bytes: u64,
    pub files_extracted: u64,
    pub message: String,
    pub error: Option<CoreError>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegStatus {
    pub installed: bool,
    pub verified_ok: bool,
    pub version: Option<String>,
    pub license: Option<String>,
    pub bin_dir: Option<PathBuf>,
    pub ffmpeg_exe: Option<PathBuf>,
    pub ffprobe_exe: Option<PathBuf>,
    pub archive_sha256: Option<String>,
    pub source_page_url: Option<String>,
    pub installed_at_unix: Option<u64>,
    pub self_test_passed: bool,
}

#[derive(Debug, Clone)]
pub struct FfmpegPaths {
    pub ffmpeg_exe: PathBuf,
    pub ffprobe_exe: PathBuf,
    pub version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredVersion {
    version: String,
    release: FfmpegRelease,
    verification: FfmpegRuntimeInfo,
    ffmpeg_exe_sha256: String,
    ffprobe_exe_sha256: String,
    installed_at_unix: u64,
}

pub struct FfmpegManager {
    paths: AppPaths,
    job_lock: TokioMutex<()>,
    active_cancel: Mutex<Option<CancellationToken>>,
}

struct ActiveCancelGuard<'a> {
    slot: &'a Mutex<Option<CancellationToken>>,
}
impl<'a> Drop for ActiveCancelGuard<'a> {
    fn drop(&mut self) {
        if let Ok(mut g) = self.slot.lock() { *g = None; }
    }
}

impl FfmpegManager {
    pub fn new(paths: AppPaths) -> Arc<Self> {
        Arc::new(Self { paths, job_lock: TokioMutex::new(()), active_cancel: Mutex::new(None) })
    }

    pub fn paths(&self) -> AppPaths { self.paths.clone() }

    fn read_stored(&self) -> Option<StoredVersion> {
        let text = std::fs::read_to_string(self.paths.ffmpeg_version_file()).ok()?;
        serde_json::from_str(&text).ok()
    }

    pub fn status(&self) -> FfmpegStatus {
        let bin = self.paths.ffmpeg_bin_dir();
        let ffmpeg_exe = bin.join("ffmpeg.exe");
        let ffprobe_exe = bin.join("ffprobe.exe");
        if let Some(s) = self.read_stored() {
            let files_exist = ffmpeg_exe.is_file() && ffprobe_exe.is_file();
            let self_test_ok = s.verification.basic_decode_test_passed && s.verification.ffprobe_test_passed;
            return FfmpegStatus {
                installed: files_exist && self_test_ok,
                verified_ok: files_exist && self_test_ok,
                version: Some(s.version),
                license: Some(s.release.license),
                bin_dir: Some(bin.clone()),
                ffmpeg_exe: Some(ffmpeg_exe),
                ffprobe_exe: Some(ffprobe_exe),
                archive_sha256: Some(s.release.sha256),
                source_page_url: Some(s.release.source_page_url),
                installed_at_unix: Some(s.installed_at_unix),
                self_test_passed: self_test_ok,
            };
        }
        FfmpegStatus {
            installed: false, verified_ok: false, version: None, license: None, bin_dir: Some(bin),
            ffmpeg_exe: None, ffprobe_exe: None, archive_sha256: None, source_page_url: Some(super::source::OFFICIAL_PAGE_URL.into()),
            installed_at_unix: None, self_test_passed: false,
        }
    }

    pub fn cancel_active(&self) -> bool {
        if let Ok(g) = self.active_cancel.lock() {
            if let Some(t) = g.as_ref() {
                t.cancel();
                return true;
            }
        }
        false
    }

    pub fn is_running(&self) -> bool {
        self.active_cancel.lock().map(|g| g.is_some()).unwrap_or(false)
    }

    /// Resolves ONLY our managed FFmpeg after re-verifying full SHA256 of both executables on disk.
    /// Never consults PATH or any pre-existing user FFmpeg installation.
    pub async fn resolve_verified_paths(&self) -> CoreResult<FfmpegPaths> {
        let st = self.read_stored().ok_or_else(CoreError::ffmpeg_missing)?;
        let bin = self.paths.ffmpeg_bin_dir();
        let ffmpeg_exe = bin.join("ffmpeg.exe");
        let ffprobe_exe = bin.join("ffprobe.exe");
        if !ffmpeg_exe.is_file() || !ffprobe_exe.is_file() { return Err(CoreError::ffmpeg_missing()); }

        let f_clone = ffmpeg_exe.clone();
        let f_hash = tokio::task::spawn_blocking(move || sha256_file_sync(&f_clone)).await.map_err(|e| CoreError::task(e.to_string()))??;
        let p_clone = ffprobe_exe.clone();
        let p_hash = tokio::task::spawn_blocking(move || sha256_file_sync(&p_clone)).await.map_err(|e| CoreError::task(e.to_string()))??;
        if f_hash != st.ffmpeg_exe_sha256 || p_hash != st.ffprobe_exe_sha256 {
            return Err(CoreError::security("FFmpeg 二进制文件哈希与安装记录不一致，已阻止执行（文件可能被篡改或损坏）。请在 FFmpeg 管理中重新验证安装。"));
        }
        Ok(FfmpegPaths { ffmpeg_exe, ffprobe_exe, version: st.version })
    }

    pub async fn install_or_update(
        &self,
        progress: Arc<dyn Fn(FfmpegProgress) + Send + Sync>,
        cancel: CancellationToken,
    ) -> CoreResult<FfmpegStatus> {
        self.install_or_update_with_options(progress, cancel, true, false).await
    }

    /// clean_restart=false keeps an existing `.part` and resumes via HTTP Range; direct_no_proxy bypasses proxy env.
    pub async fn install_or_update_with_options(
        &self,
        progress: Arc<dyn Fn(FfmpegProgress) + Send + Sync>,
        cancel: CancellationToken,
        clean_restart: bool,
        direct_no_proxy: bool,
    ) -> CoreResult<FfmpegStatus> {
        let _job_guard = self.job_lock.try_lock().map_err(|_| CoreError::task("已有 FFmpeg 下载/安装任务正在执行"))?;
        if let Ok(mut slot) = self.active_cancel.lock() { *slot = Some(cancel.clone()); }
        let _active_guard = ActiveCancelGuard { slot: &self.active_cancel };

        let sha_status = Arc::new(Mutex::new("pending".to_string()));
        macro_rules! emit {
            ($stage:expr, $version:expr, $downloaded:expr, $total:expr, $speed:expr, $percent:expr, $sha:expr, $exb:expr, $exf:expr, $msg:expr, $err:expr $(,)?) => {{
                progress(FfmpegProgress {
                    stage: ($stage).to_string(),
                    version: $version,
                    archive_name: Some("ffmpeg-release-full.7z".into()),
                    downloaded_bytes: $downloaded,
                    total_bytes: $total,
                    speed_bps: $speed,
                    percent: $percent,
                    sha256_status: ($sha).to_string(),
                    extracted_bytes: $exb,
                    files_extracted: $exf,
                    message: ($msg).into(),
                    error: $err,
                })
            }};
        }

        emit!("resolving", None, 0, None, 0.0, None, "pending", 0, 0, "正在从官方发布页解析 Release Full Static 版本与 SHA256…", None);
        self.paths.ensure()?;

        let inner: CoreResult<FfmpegStatus> = async {
            let release = resolve_latest_release().await?;
            if cancel.is_cancelled() { return Err(CoreError::cancelled()); }

            // Step 1: resilient streaming download with Range resume across stalls/disconnections.
            let client = streaming_http_client(direct_no_proxy)?;
            let dl_dir = self.paths.ffmpeg_download_dir();
            std::fs::create_dir_all(&dl_dir)?;
            let part_path = dl_dir.join(format!("resume-ffmpeg-release-full-{}.part", release.version));
            // Cross-process exclusive lock: prevents two app windows appending to the same .part simultaneously.
            // OS releases file lock automatically on process exit/crash.
            let lock_file_path = dl_dir.join(".ffmpeg-download.lock");
            let lock_file = std::fs::OpenOptions::new().create(true).read(true).write(true).open(&lock_file_path)?;
            fs2::FileExt::try_lock_exclusive(&lock_file).map_err(|_| CoreError::task("另一个 Video Analyzer 进程正在下载 FFmpeg（跨进程锁已生效）"))?;
            let archive_path = dl_dir.join(format!("ffmpeg-release-full-{}.7z", release.version));
            let mut pre_verified: Option<VerifiedArchive> = None;
            if !clean_restart && archive_path.is_file() {
                emit!("sha256", Some(release.version.clone()), 0, None, 0.0, None, "checking", 0, 0, "发现本地已下载归档，正在重新核验官方 SHA256（通过则免重下）…", None);
                let ap = archive_path.clone();
                let exp = release.sha256.clone();
                let cc = cancel.clone();
                let chk = tokio::task::spawn_blocking(move || verify_sha256_blocking(&ap, &exp, cc, None)).await
                    .map_err(|e| CoreError::task(format!("本地归档校验线程异常: {e}")))?;
                match chk {
                    Ok(v) => { pre_verified = Some(v); }
                    Err(e) => {
                        if e.code == "CANCELLED" { return Err(e); }
                        let _ = std::fs::remove_file(&archive_path);
                    }
                }
            }
            if pre_verified.is_none() {
            if clean_restart && part_path.exists() { std::fs::remove_file(&part_path)?; }

            let mut total_bytes: Option<u64> = None;
            let mut reconnects = 0u32;
            let mut window: VecDeque<(Instant, u64)> = VecDeque::new();
            let mut last_emit = Instant::now();

            loop {
                if cancel.is_cancelled() { return Err(CoreError::cancelled()); }
                let mut downloaded = tokio::fs::metadata(&part_path).await.map(|m| m.len()).unwrap_or(0);
                let avail = fs2::available_space(&dl_dir).unwrap_or(u64::MAX);
                if avail < 300 * 1024 * 1024 { return Err(CoreError::new("DISK_SPACE", "下载磁盘剩余空间不足 300 MB，已暂停")); }

                let mut req = client.get(&release.archive_url).header("Accept-Encoding", "identity");
                if downloaded > 0 {
                    req = req.header("Range", format!("bytes={downloaded}-"));
                }
                let resp = match req.send().await {
                    Ok(r) => r,
                    Err(e) => {
                        reconnects += 1;
                        if reconnects > 24 { return Err(CoreError::http(format!("网络连接多次失败（已重连 {reconnects} 次）：{e}。已保留部分文件，可稍后继续断点下载"))); }
                        emit!("downloading", Some(release.version.clone()), downloaded, total_bytes, 0.0, total_bytes.map(|t| downloaded as f64 / t.max(1) as f64 * 100.0), "pending", 0, 0, format!("连接失败，2 秒后重试（第 {reconnects} 次重连）…"), None);
                        tokio::select! { biased; _ = cancel.cancelled() => return Err(CoreError::cancelled()), _ = tokio::time::sleep(Duration::from_secs(2)) => {} }
                        continue;
                    }
                };
                if resp.status().as_u16() >= 400 {
                    return Err(CoreError::http(format!("下载服务器返回 HTTP {}，已停止（未写入错误页到压缩包）", resp.status().as_u16())));
                }

                let status_code = resp.status().as_u16();
                let content_range = resp.headers().get("content-range").and_then(|v| v.to_str().ok()).map(str::to_string);
                if downloaded > 0 {
                    // Must be HTTP 206 and Content-Range must start at our exact byte offset, otherwise never append.
                    let expected_prefix = format!("bytes {downloaded}-");
                    let range_ok = status_code == 206 && content_range.as_deref().map(|s| s.starts_with(&expected_prefix)).unwrap_or(false);
                    if !range_ok {
                        drop(resp);
                        let _ = std::fs::remove_file(&part_path);
                        return Err(CoreError::security("服务器不支持断点续传或 Range 起点不匹配，已清理不连续的部分文件以防拼接损坏，请重新下载"));
                    }
                }
                let final_url = resp.url().clone();
                if final_url.host_str() != Some("www.gyan.dev") {
                    return Err(CoreError::security(format!("下载重定向到了非可信域: {}", final_url)));
                }
                let final_name = final_url.path_segments().and_then(|mut s| s.next_back()).unwrap_or("");
                let expected_pkg_name = format!("ffmpeg-{}-full_build.7z", release.version);
                if final_name != "ffmpeg-release-full.7z" && final_name != expected_pkg_name {
                    return Err(CoreError::security(format!("最终下载文件不是指定的 Release Full Static（可能版本更新中，请重试）: {final_name}")));
                }

                if let Some(cr) = &content_range {
                    if let Some(slash) = cr.rfind('/') {
                        if let Ok(total) = cr[slash + 1..].trim().parse::<u64>() { total_bytes = Some(total); }
                    }
                }
                if total_bytes.is_none() {
                    if status_code == 206 { total_bytes = resp.content_length().map(|cl| downloaded + cl); }
                    else { total_bytes = resp.content_length(); }
                }

                let mut file = tokio::fs::OpenOptions::new().create(true).append(true).open(&part_path).await?;
                let mut stream = resp.bytes_stream();
                let mut clean_eof = false;
                let mut stream_broken = false;
                let conn_start = Instant::now();
                window.clear();

                loop {
                    let next = tokio::select! {
                        biased;
                        _ = cancel.cancelled() => {
                            let _ = file.flush().await;
                            return Err(CoreError::cancelled()); // keep .part for resume
                        }
                        r = tokio::time::timeout(Duration::from_secs(30), stream.next()) => r,
                    };
                    match next {
                        Err(_) => { stream_broken = true; break; } // 30s stall -> reconnect from downloaded
                        Ok(None) => { clean_eof = true; break; }
                        Ok(Some(Ok(chunk))) => {
                            file.write_all(&chunk).await?;
                            downloaded += chunk.len() as u64;
                            let now = Instant::now();
                            window.push_back((now, downloaded));
                            while window.front().map(|(t, _)| now.duration_since(*t).as_secs_f64() > 6.0).unwrap_or(false) { window.pop_front(); }
                            // Speed floor: a trickling connection (<30 KB/s for 6s) never triggers inactivity timeout.
                            // Drop it and Range-resume over a fresh TCP connection to find a faster edge route.
                            if now.duration_since(conn_start).as_secs_f64() >= 6.0 && window.len() >= 2 {
                                let (bt, bb) = window.front().copied().unwrap();
                                let avg_speed = downloaded.saturating_sub(bb) as f64 / now.duration_since(bt).as_secs_f64().max(0.1);
                                if avg_speed < 30_000.0 {
                                    stream_broken = true;
                                    break;
                                }
                            }
                            if last_emit.elapsed().as_millis() >= 250 {
                                let (base_t, base_b) = window.front().copied().unwrap_or((now, downloaded));
                                let dt = now.duration_since(base_t).as_secs_f64().max(0.01);
                                let speed = (downloaded.saturating_sub(base_b)) as f64 / dt;
                                let pct = total_bytes.map(|t| if t > 0 { (downloaded as f64 / t as f64) * 100.0 } else { 0.0 });
                                emit!("downloading", Some(release.version.clone()), downloaded, total_bytes, speed, pct, "pending", 0, 0, format!("正在下载 · {:.2} MB/s{}", speed / 1e6, if reconnects > 0 { format!("（已断点重连 {reconnects} 次）") } else { String::new() }), None);
                                last_emit = now;
                            }
                        }
                        Ok(Some(Err(_))) => { stream_broken = true; break; }
                    }
                }
                let _ = file.flush().await;
                file.sync_all().await.ok();
                drop(file);

                if let Some(t) = total_bytes {
                    if downloaded > t {
                        let _ = std::fs::remove_file(&part_path);
                        return Err(CoreError::http("下载字节数超过预期总大小，文件异常"));
                    }
                    if downloaded == t && clean_eof { break; }
                } else if clean_eof {
                    break;
                }

                reconnects += 1;
                if reconnects > 64 {
                    return Err(CoreError::http(format!("网络低速/中断超过重连上限（{reconnects} 次），已保留 {downloaded} 字节在断点缓存，可稍后继续下载")));
                }
                emit!("downloading", Some(release.version.clone()), downloaded, total_bytes, 0.0, total_bytes.map(|t| downloaded as f64 / t.max(1) as f64 * 100.0), "pending", 0, 0, format!("连接停滞或速度过低，1 秒后换新连接继续断点下载（第 {reconnects} 次续传）…"), None);
                tokio::select! { biased; _ = cancel.cancelled() => return Err(CoreError::cancelled()), _ = tokio::time::sleep(Duration::from_millis(1000)) => {} }
                let _ = stream_broken;
            }

            let final_size = tokio::fs::metadata(&part_path).await?.len();
            let archive_path = dl_dir.join(format!("ffmpeg-release-full-{}.7z", release.version));
            if archive_path.exists() { std::fs::remove_file(&archive_path)?; }
            tokio::fs::rename(&part_path, &archive_path).await?;
            let downloaded = final_size;
            let total_bytes = total_bytes.or(Some(final_size));

            // Step 2: mandatory SHA256 before any extraction or execution.
            emit!("sha256", Some(release.version.clone()), downloaded, total_bytes, 0.0, Some(100.0), "checking", 0, 0, "正在计算并比对官方 SHA256…", None);
            if let Ok(mut g) = sha_status.lock() { *g = "checking".into(); }
            let sha_result = {
                let ap = archive_path.clone();
                let exp = release.sha256.clone();
                let cancel_c = cancel.clone();
                tokio::task::spawn_blocking(move || verify_sha256_blocking(&ap, &exp, cancel_c, None)).await
                    .map_err(|e| CoreError::task(format!("哈希线程异常: {e}")))?
            };
            let verified: VerifiedArchive = match sha_result {
                Ok(v) => v,
                Err(e) => {
                    // Bad or interrupted bytes never remain as an installable archive.
                    let _ = std::fs::remove_file(&archive_path);
                    return Err(e);
                }
            };

            if cancel.is_cancelled() {
                return Err(CoreError::cancelled()); // keep SHA256-verified archive for instant retry
            }
            if let Ok(mut g) = sha_status.lock() { *g = "passed".into(); }
            emit!("sha256", Some(release.version.clone()), downloaded, total_bytes, 0.0, Some(100.0), "passed", 0, 0, "SHA256 校验通过，允许进入安全解压", None);
            pre_verified = Some(verified);
            }
            let verified: VerifiedArchive = pre_verified.expect("verified archive available");
            let downloaded = verified.size_bytes();
            let total_bytes: Option<u64> = Some(downloaded);

            // Step 3: guarded 7z extraction in spawn_blocking (never blocks UI runtime threads),
            // with live progress events pushed every 300ms while extraction is running.
            clean_staging_leftovers(&self.paths.ffmpeg_staging_dir());
            emit!("extracting", Some(release.version.clone()), downloaded, total_bytes, 0.0, None, "passed", 0, 0, "开始安全解压（纯 Rust 解压大文件约需 1–3 分钟，字节数持续实时刷新）…", None);
            let staging = self.paths.ffmpeg_staging_dir().join(format!("extract-{}", unique_stamp()));
            let mut staging_guard = StagingGuard { dirs: vec![staging.clone()], armed: true };
            let ex_stats = Arc::new(Mutex::new((0u64, 0u64, 0u64)));
            let ex_stats_c = ex_stats.clone();
            let cancel_ext = cancel.clone();
            let ex_done = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let ex_done_c = ex_done.clone();

            let prog_mon = progress.clone();
            let ver_mon = release.version.clone();
            let stats_mon = ex_stats.clone();
            let mon_done = ex_done.clone();
            let dl_mon = downloaded;
            let tot_mon = total_bytes;
            let monitor = tokio::spawn(async move {
                let mut tick = tokio::time::interval(Duration::from_millis(300));
                tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                loop {
                    tick.tick().await;
                    let (b, f, tot_u) = *stats_mon.lock().unwrap_or_else(|p| p.into_inner());
                    let pct = if tot_u > 0 { Some((b as f64 / tot_u as f64 * 100.0).min(99.9)) } else { None };
                    prog_mon(FfmpegProgress {
                        stage: "extracting".into(), version: Some(ver_mon.clone()), archive_name: Some("ffmpeg-release-full.7z".into()),
                        downloaded_bytes: dl_mon, total_bytes: tot_mon, speed_bps: 0.0, percent: pct, sha256_status: "passed".into(),
                        extracted_bytes: b, files_extracted: f, message: format!("安全解压中（纯 Rust 解码约需 1–3 分钟）· 已写出 {:.1} / {:.1} MB · 完成 {} 个文件", b as f64 / 1e6, tot_u as f64 / 1e6, f), error: None,
                    });
                    if mon_done.load(std::sync::atomic::Ordering::Relaxed) { break; }
                }
            });

            let staging_for_job = staging.clone();
            let ex_result = tokio::task::spawn_blocking(move || {
                let prog_cb: Arc<dyn Fn(u64, u64, u64) + Send + Sync> = Arc::new(move |b, f, tot_u| {
                    if let Ok(mut s) = ex_stats_c.lock() { *s = (b, f, tot_u); }
                });
                extract_archive_guarded(&verified, true, &staging_for_job, 3 * 1024 * 1024 * 1024, cancel_ext, Some(prog_cb))
            }).await;
            ex_done_c.store(true, std::sync::atomic::Ordering::Relaxed);
            monitor.abort();
            let ex_result = ex_result.map_err(|e| CoreError::new("EXTRACT_FAILED", format!("解压线程异常: {e}")))?;
            if let Err(e) = ex_result {
                // Keep the SHA256-verified archive so retry skips network download; staging_guard cleans temp dirs.
                return Err(if e.code == "CANCELLED" { e } else { CoreError::new("EXTRACT_FAILED", format!("解压失败: {}（已保留已验证的下载归档，重试无需重新下载；临时目录已清理）", e.message)) });
            }
            let (ex_b, ex_f, _) = *ex_stats.lock().unwrap_or_else(|p| p.into_inner());
            emit!("extracting", Some(release.version.clone()), downloaded, total_bytes, 0.0, Some(100.0), "passed", ex_b, ex_f, "安全解压完成，开始定位程序文件…", None);

            // Locate root folder containing bin/ffmpeg.exe & bin/ffprobe.exe without following symlinks.
            let payload_root = find_ffmpeg_package_root(&staging)?;
            let staged_bin = self.paths.ffmpeg_staging_dir().join(format!("verified-bin-{}", unique_stamp()));
            std::fs::create_dir_all(&staged_bin)?;
            staging_guard.dirs.push(staged_bin.clone());
            let src_bin = payload_root.join("bin");
            for name in ["ffmpeg.exe", "ffprobe.exe", "ffplay.exe"] {
                let s = src_bin.join(name);
                if s.is_file() { std::fs::copy(&s, staged_bin.join(name))?; }
            }
            let staged_lic = self.paths.ffmpeg_staging_dir().join(format!("verified-licenses-{}", unique_stamp()));
            std::fs::create_dir_all(&staged_lic)?;
            staging_guard.dirs.push(staged_lic.clone());
            copy_license_docs(&payload_root, &staged_lic);

            // Step 4: run version & functional self-test on staged SHA256-verified binaries BEFORE switching live dir.
            // Retry whole self-test on transient Windows AV scan locks of freshly written 230MB executables.
            emit!("verifying", Some(release.version.clone()), downloaded, total_bytes, 0.0, None, "passed", ex_stats.lock().map(|s| s.0).unwrap_or(0), ex_stats.lock().map(|s| s.1).unwrap_or(0), "正在执行版本检测与基本解码/探测自检…", None);
            let mut st_attempt = 0u32;
            let runtime_info = loop {
                st_attempt += 1;
                match self_test_runtime(&staged_bin).await {
                    Ok(info) => break info,
                    Err(e) if e.code != "CANCELLED" && st_attempt < 3 => {
                        emit!("verifying", Some(release.version.clone()), downloaded, total_bytes, 0.0, None, "passed", ex_stats.lock().map(|s| s.0).unwrap_or(0), ex_stats.lock().map(|s| s.1).unwrap_or(0), format!("自检遇到瞬时错误（{}），稍后自动重试（第 {}/3 次）…", e.message, st_attempt + 1), None);
                        tokio::select! { biased; _ = cancel.cancelled() => return Err(CoreError::cancelled()), _ = tokio::time::sleep(Duration::from_millis(900 * st_attempt as u64)) => {} }
                    }
                    Err(e) => return Err(CoreError::new("SELFTEST_FAILED", format!("FFmpeg 自检未通过（已尝试 {st_attempt} 次）：{}（已保留下载归档，可直接重试）", e.message))),
                }
            };
            let sb = staged_bin.join("ffmpeg.exe");
            let f_sha = tokio::task::spawn_blocking(move || sha256_file_sync(&sb)).await.map_err(|e| CoreError::task(e.to_string()))??;
            let sbin2 = staged_bin.clone();
            let p_sha = tokio::task::spawn_blocking(move || sha256_file_sync(&sbin2.join("ffprobe.exe"))).await.map_err(|e| CoreError::task(e.to_string()))??;

            // Atomic-ish swap on same volume inside ffmpeg_root, with retry on transient locks and full rollback.
            let root = self.paths.ffmpeg_root();
            std::fs::create_dir_all(&root)?;
            let live_bin = self.paths.ffmpeg_bin_dir();
            let live_lic = root.join("licenses");
            let mut swap_attempt = 0u32;
            let (bak_bin, bak_lic) = loop {
                swap_attempt += 1;
                match swap_into_live(&live_bin, &live_lic, &staged_bin, &staged_lic) {
                    Ok(baks) => break baks,
                    Err(e) if swap_attempt < 5 => {
                        emit!("verifying", Some(release.version.clone()), downloaded, total_bytes, 0.0, None, "passed", ex_stats.lock().map(|s| s.0).unwrap_or(0), ex_stats.lock().map(|s| s.1).unwrap_or(0), format!("切换目录遇到文件占用（{e}），稍后重试（第 {swap_attempt}/5 次）…"), None);
                        tokio::select! { biased; _ = cancel.cancelled() => return Err(CoreError::cancelled()), _ = tokio::time::sleep(Duration::from_millis(600 * swap_attempt as u64)) => {} }
                    }
                    Err(e) => return Err(CoreError::new("SWAP_FAILED", format!("切换正式目录失败（已重试 {swap_attempt} 次并回滚）：{e}"))),
                }
            };

            let stored = StoredVersion {
                version: release.version.clone(),
                release: release.clone(),
                verification: runtime_info,
                ffmpeg_exe_sha256: f_sha,
                ffprobe_exe_sha256: p_sha,
                installed_at_unix: crate::util::now_unix_secs(),
            };
            let write_res = serde_json::to_vec_pretty(&stored)
                .map_err(|e| CoreError::new("INTERNAL", e.to_string()))
                .and_then(|json| atomic_write_bytes(&self.paths.ffmpeg_version_file(), &json));
            if let Err(e) = write_res {
                rollback_live(&live_bin, &live_lic, bak_bin, bak_lic);
                return Err(e);
            }

            if let Some(b) = bak_bin { let _ = std::fs::remove_dir_all(b); }
            if let Some(l) = bak_lic { let _ = std::fs::remove_dir_all(l); }
            let _ = std::fs::remove_dir_all(&staging);
            let _ = std::fs::remove_file(&archive_path);
            staging_guard.armed = false;

            // Also drop a local copy of upstream build license notes into version dir for compliance.
            emit!("completed", Some(release.version.clone()), downloaded, total_bytes, 0.0, Some(100.0), "passed", ex_stats.lock().map(|s| s.0).unwrap_or(0), ex_stats.lock().map(|s| s.1).unwrap_or(0), format!("FFmpeg {} Release Full Static 安装与自检完成", release.version), None);
            Ok(self.status())
        }.await;

        match &inner {
            Ok(_) => {}
            Err(e) => {
                let cancelled = e.code == "CANCELLED" || cancel.is_cancelled();
                let sha_s = sha_status.lock().map(|g| g.clone()).unwrap_or_else(|_| "failed".into());
                let stage = if cancelled { "cancelled" } else { "failed" };
                let sha_final = if e.code == "CHECKSUM_MISMATCH" { "failed" } else { sha_s.as_str() };
                let msg = if cancelled { "任务已取消/暂停；已下载部分保留在断点缓存中，可继续下载".to_string() } else { e.message.clone() };
                let err_opt = if cancelled { None } else { Some(e.clone()) };
                emit!(stage, None, 0, None, 0.0, None, sha_final, 0, 0, msg, err_opt);
            }
        }
        inner
    }
}

struct StagingGuard {
    dirs: Vec<PathBuf>,
    armed: bool,
}

impl Drop for StagingGuard {
    fn drop(&mut self) {
        if self.armed {
            for d in &self.dirs {
                let _ = std::fs::remove_dir_all(d);
            }
        }
    }
}

/// Remove only our own staging subdirectories left over from crashed/interrupted runs.
fn clean_staging_leftovers(staging_root: &Path) {
    if let Ok(rd) = std::fs::read_dir(staging_root) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            let ours = name.starts_with("extract-") || name.starts_with("verified-bin-") || name.starts_with("verified-licenses-") || name.starts_with("selftest-");
            if !ours { continue; }
            if let Ok(meta) = std::fs::symlink_metadata(e.path()) {
                if meta.is_dir() && !meta.file_type().is_symlink() {
                    let _ = std::fs::remove_dir_all(e.path());
                }
            }
        }
    }
}

fn swap_into_live(live_bin: &Path, live_lic: &Path, staged_bin: &Path, staged_lic: &Path) -> std::io::Result<(Option<PathBuf>, Option<PathBuf>)> {
    let mut bak_bin = None;
    if live_bin.exists() {
        let b = live_bin.with_file_name(format!("bin.backup-{}", unique_stamp()));
        std::fs::rename(live_bin, &b)?;
        bak_bin = Some(b);
    }
    if let Err(e) = std::fs::rename(staged_bin, live_bin) {
        if let Some(b) = &bak_bin { let _ = std::fs::rename(b, live_bin); }
        return Err(e);
    }
    let mut bak_lic = None;
    if live_lic.exists() {
        let l = live_lic.with_file_name(format!("licenses.backup-{}", unique_stamp()));
        if let Err(e) = std::fs::rename(live_lic, &l) {
            let _ = std::fs::remove_dir_all(live_bin);
            if let Some(b) = &bak_bin { let _ = std::fs::rename(b, live_bin); }
            return Err(e);
        }
        bak_lic = Some(l);
    }
    if let Err(e) = std::fs::rename(staged_lic, live_lic) {
        if let Some(l) = &bak_lic { let _ = std::fs::rename(l, live_lic); }
        let _ = std::fs::remove_dir_all(live_bin);
        if let Some(b) = &bak_bin { let _ = std::fs::rename(b, live_bin); }
        return Err(e);
    }
    Ok((bak_bin, bak_lic))
}

fn rollback_live(live_bin: &Path, live_lic: &Path, bak_bin: Option<PathBuf>, bak_lic: Option<PathBuf>) {
    if live_bin.exists() { let _ = std::fs::remove_dir_all(live_bin); }
    if live_lic.exists() { let _ = std::fs::remove_dir_all(live_lic); }
    if let Some(b) = bak_bin { let _ = std::fs::rename(b, live_bin); }
    if let Some(l) = bak_lic { let _ = std::fs::rename(l, live_lic); }
}

fn find_ffmpeg_package_root(staging: &Path) -> CoreResult<PathBuf> {
    fn walk(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
        if depth > 4 { return; }
        let bin = dir.join("bin");
        if bin.join("ffmpeg.exe").is_file() && bin.join("ffprobe.exe").is_file() {
            out.push(dir.to_path_buf());
            return;
        }
        if let Ok(rd) = std::fs::read_dir(dir) {
            for e in rd.flatten() {
                let p = e.path();
                if let Ok(meta) = std::fs::symlink_metadata(&p) {
                    if meta.file_type().is_dir() && !meta.file_type().is_symlink() { walk(&p, depth + 1, out); }
                }
            }
        }
    }
    let mut candidates = Vec::new();
    walk(staging, 0, &mut candidates);
    candidates.into_iter().next().ok_or_else(|| CoreError::new("EXTRACT_LAYOUT", "解压后未找到包含 bin/ffmpeg.exe 与 bin/ffprobe.exe 的目录，构建布局可能异常"))
}

fn copy_license_docs(root: &Path, dest: &Path) {
    if let Ok(rd) = std::fs::read_dir(root) {
        for e in rd.flatten() {
            let p = e.path();
            let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
            let lower = name.to_lowercase();
            let is_doc = lower.ends_with(".txt") || lower.ends_with(".md") || lower.starts_with("license") || lower == "readme";
            if is_doc {
                if let Ok(m) = std::fs::metadata(&p) {
                    if m.is_file() && m.len() < 4 * 1024 * 1024 {
                        let _ = std::fs::copy(&p, dest.join(name));
                    }
                }
            }
        }
    }
}
