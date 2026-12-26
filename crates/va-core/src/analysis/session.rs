use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use super::aggregate::{BucketAcc, StreamAccumulator};
use super::peaks::{find_fluctuations, find_jumps, find_top_peaks};
use super::types::*;
use crate::error::{CoreError, CoreResult};

#[derive(Debug, Clone)]
pub struct StreamBuckets {
    pub stream_index: usize,
    pub kind: String,
    pub fine_step: f64,
    pub fine: BTreeMap<i64, BucketAcc>,
    pub keyframe_times_rel: Vec<f64>,
    pub unassigned_packets: u64,
    pub unassigned_bytes: u64,
}

impl StreamBuckets {
    fn from_acc(acc: StreamAccumulator, origin_fine_idx: i64, origin_sec: f64) -> Self {
        let mut fine = BTreeMap::new();
        for (idx, v) in acc.fine {
            let rel = idx - origin_fine_idx;
            if rel >= 0 { fine.insert(rel, v); }
        }
        let mut kfs: Vec<f64> = acc.keyframe_times.into_iter().map(|t| (t - origin_sec).max(0.0)).collect();
        kfs.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        kfs.dedup_by(|a, b| (*a - *b).abs() < 1e-4);
        Self { stream_index: acc.stream_index, kind: acc.codec_type, fine_step: acc.fine_step, fine, keyframe_times_rel: kfs, unassigned_packets: acc.unassigned_packets, unassigned_bytes: acc.unassigned_bytes }
    }

    pub fn last_end_sec(&self) -> f64 {
        self.fine.keys().next_back().map(|i| (*i + 1) as f64 * self.fine_step).unwrap_or(0.0)
    }

    /// Sum bytes/packets over [s0, s1). For bucket-aligned boundaries overlap weight is exactly 1.0.
    pub fn sum_range(&self, s0: f64, s1: f64) -> BucketAcc {
        let mut out = BucketAcc::default();
        let step = self.fine_step;
        if s1 <= s0 { return out; }
        let i0 = (s0 / step).floor() as i64;
        let i1 = (s1 / step).ceil() as i64;
        for i in i0..=i1 {
            if let Some(acc) = self.fine.get(&i) {
                let b0 = i as f64 * step;
                let b1 = b0 + step;
                let ov = (s1.min(b1) - s0.max(b0)).max(0.0);
                if ov <= 1e-12 { continue; }
                if ov >= step - 1e-9 {
                    out.bytes += acc.bytes;
                    out.packets += acc.packets;
                    out.keyframes += acc.keyframes;
                } else {
                    let w = ov / step;
                    out.bytes += (acc.bytes as f64 * w).round() as u64;
                    out.packets += (acc.packets as f64 * w).round() as u64;
                }
            }
        }
        out
    }

    pub fn build_series(&self, audio: Option<&StreamBuckets>, start_sec: f64, end_sec: f64, requested_bucket: f64) -> (f64, Vec<ViewBucket>) {
        // Partition fine buckets via integer div_euclid so EVERY fine bucket lands in EXACTLY ONE output bucket.
        // This guarantees exact integer byte conservation across all bucket widths with zero partial-bucket rounding.
        let k = ((requested_bucket.max(self.fine_step) / self.fine_step).ceil() as i64).max(1);
        let out_step = k as f64 * self.fine_step;

        let i_lo = (start_sec.max(0.0) / out_step).floor() as i64;
        let i_hi = (end_sec.max(0.0) / out_step).ceil() as i64;

        let mut groups: BTreeMap<i64, (BucketAcc, BucketAcc)> = BTreeMap::new();
        for (fi, acc) in &self.fine {
            let gi = fi.div_euclid(k);
            if gi < i_lo || gi >= i_hi { continue; }
            let entry = groups.entry(gi).or_default();
            entry.0.bytes += acc.bytes;
            entry.0.packets += acc.packets;
            entry.0.keyframes += acc.keyframes;
        }
        if let Some(a) = audio {
            for (fi, acc) in &a.fine {
                let gi = fi.div_euclid(k);
                if gi < i_lo || gi >= i_hi { continue; }
                let entry = groups.entry(gi).or_default();
                entry.1.bytes += acc.bytes;
                entry.1.packets += acc.packets;
                entry.1.keyframes += acc.keyframes;
            }
        }

        let mut out = Vec::with_capacity(groups.len().min(25_000));
        for (gi, (vb, ab)) in groups.into_iter().take(25_000) {
            let start = gi as f64 * out_step;
            let video_mbps = (vb.bytes as f64 * 8.0) / (out_step * 1e6);
            let audio_kbps = (ab.bytes as f64 * 8.0) / (out_step * 1e3);
            out.push(ViewBucket {
                start: round6(start.max(0.0)),
                end: round6(start + out_step),
                duration: round6(out_step),
                video_mbps,
                audio_kbps,
                total_mbps: video_mbps + audio_kbps / 1000.0,
                video_bytes: vb.bytes,
                audio_bytes: ab.bytes,
                video_packets: vb.packets,
                audio_packets: ab.packets,
                keyframe_packets: vb.keyframes,
                video_gap: vb.bytes == 0,
            });
        }
        (out_step, out)
    }
}

fn round6(x: f64) -> f64 { (x * 1e6).round() / 1e6 }

pub struct AnalysisSession {
    pub summary: SessionSummary,
    streams: BTreeMap<usize, StreamBuckets>,
}

pub type SessionHandle = Arc<Mutex<AnalysisSession>>;

impl AnalysisSession {
    pub fn from_accumulators(
        accs: Vec<StreamAccumulator>,
        metadata: MediaMetadata,
        basis: TimeBasis,
        stderr_warnings: Vec<String>,
        origin_sec: f64,
        duration_sec: f64,
    ) -> Self {
        let fine_step = accs.first().map(|a| a.fine_step).unwrap_or(0.1);
        let origin_fine_idx = (origin_sec / fine_step).round() as i64;
        let mut streams = BTreeMap::new();
        let mut unassigned_packets = 0u64;
        let mut unassigned_bytes = 0u64;
        let mut dts_fallback = 0u64;
        let mut total_packets = 0u64;
        let mut discontinuities = Vec::new();

        for acc in accs {
            unassigned_packets += acc.unassigned_packets;
            unassigned_bytes += acc.unassigned_bytes;
            dts_fallback += acc.fallback_packets;
            total_packets += acc.packet_count;
            for (t, delta) in &acc.raw_dts_jumps {
                discontinuities.push(Discontinuity {
                    stream_index: acc.stream_index,
                    time_sec: round6((t - origin_sec).max(0.0)),
                    kind: if *delta > 0.0 { "forward_jump".into() } else { "backward_jump".into() },
                    delta_sec: round6(*delta),
                });
            }
            streams.insert(acc.stream_index, StreamBuckets::from_acc(acc, origin_fine_idx, origin_sec));
        }
        discontinuities.sort_by(|a, b| a.time_sec.partial_cmp(&b.time_sec).unwrap_or(std::cmp::Ordering::Equal));
        let truncated = discontinuities.len() > 500;
        discontinuities.truncate(500);
        let mut warnings = metadata.warnings.clone();
        warnings.extend(stderr_warnings);
        if truncated { warnings.push("时间戳跳变事件超过 500 条，列表仅展示前 500 条".into()); }

        let summary = SessionSummary {
            analyzed_file_size_bytes: metadata.file_size_bytes,
            metadata,
            duration_sec,
            fine_bucket_sec: fine_step,
            basis,
            unassigned_packets,
            unassigned_bytes,
            dts_fallback_packets: dts_fallback,
            total_packets,
            discontinuities,
            stderr_warnings: warnings,
        };
        Self { summary, streams }
    }

    fn video_stream(&self, idx: usize) -> CoreResult<&StreamBuckets> {
        self.streams.get(&idx).filter(|s| s.kind == "video").ok_or_else(|| CoreError::invalid(format!("视频流索引 {idx} 不存在")))
    }
    fn audio_stream(&self, idx: usize) -> Option<&StreamBuckets> {
        self.streams.get(&idx).filter(|s| s.kind == "audio")
    }

    pub fn stream_indices(&self, video: bool) -> Vec<usize> {
        self.streams.values().filter(|s| if video { s.kind == "video" } else { s.kind == "audio" }).map(|s| s.stream_index).collect()
    }

    pub fn try_view(&self, video_idx: usize, audio_idx: Option<usize>, start_sec: f64, end_sec: f64, requested_bucket: f64) -> CoreResult<(f64, Vec<ViewBucket>)> {
        let v = self.video_stream(video_idx)?;
        if !start_sec.is_finite() || !end_sec.is_finite() || !requested_bucket.is_finite() || requested_bucket <= 0.0 {
            return Err(CoreError::invalid("视图时间范围或桶宽参数非法"));
        }
        let a = audio_idx.and_then(|i| self.audio_stream(i));
        Ok(v.build_series(a, start_sec, end_sec, requested_bucket))
    }

    pub fn view(&self, video_idx: usize, audio_idx: Option<usize>, start_sec: f64, end_sec: f64, requested_bucket: f64) -> (f64, Vec<ViewBucket>) {
        self.try_view(video_idx, audio_idx, start_sec, end_sec, requested_bucket).unwrap_or_default()
    }

    pub fn interval_stats(&self, video_idx: usize, audio_idx: Option<usize>, start_sec: f64, end_sec: f64, bucket_sec: f64) -> CoreResult<IntervalStats> {
        let dur = self.summary.duration_sec.max(1e-6);
        let s0 = if start_sec.is_finite() { start_sec.clamp(0.0, (dur - 1e-6).max(0.0)) } else { 0.0 };
        let raw_s1 = if end_sec.is_finite() { end_sec } else { dur };
        let mut s1 = if raw_s1 > s0 { raw_s1.min(dur) } else { (s0 + 1e-6).min(dur) };
        if s1 <= s0 { s1 = dur; }
        let v = self.video_stream(video_idx)?;
        let vb = v.sum_range(s0, s1);
        let ab = audio_idx.and_then(|i| self.audio_stream(i)).map(|a| a.sum_range(s0, s1)).unwrap_or_default();

        let kf_times: Vec<f64> = v.keyframe_times_rel.iter().copied().filter(|t| *t >= s0 - 1e-6 && *t < s1 - 1e-6).map(round6).collect();
        let (_, series) = self.try_view(video_idx, audio_idx, s0, s1, bucket_sec.max(0.05))?;
        let mut peak_v = 0.0f64;
        let mut peak_v_t = s0;
        let mut peak_tot = 0.0f64;
        let mut min_v = f64::INFINITY;
        let mut zero_buckets = 0u64;
        for b in &series {
            if b.video_mbps > peak_v { peak_v = b.video_mbps; peak_v_t = b.start; }
            if b.total_mbps > peak_tot { peak_tot = b.total_mbps; }
            if b.video_bytes == 0 { zero_buckets += 1; } else if b.video_mbps < min_v { min_v = b.video_mbps; }
        }
        if !min_v.is_finite() { min_v = 0.0; }
        let duration_sec = s1 - s0;
        let video_avg = (vb.bytes as f64 * 8.0) / (duration_sec * 1e6);
        let audio_avg = (ab.bytes as f64 * 8.0) / (duration_sec * 1e3);
        let avg_kf = if kf_times.len() >= 2 {
            Some((kf_times[kf_times.len() - 1] - kf_times[0]) / (kf_times.len() - 1) as f64)
        } else { None };

        Ok(IntervalStats {
            start_sec: round6(s0),
            end_sec: round6(s1),
            duration_sec: round6(duration_sec),
            video_stream_index: video_idx,
            audio_stream_index: audio_idx,
            video_bytes: vb.bytes,
            audio_bytes: ab.bytes,
            video_packets: vb.packets,
            audio_packets: ab.packets,
            keyframe_packets: kf_times.len() as u64,
            video_avg_mbps: video_avg,
            audio_avg_kbps: audio_avg,
            total_avg_mbps: video_avg + audio_avg / 1000.0,
            peak_video_bucket_mbps: peak_v,
            peak_video_bucket_time: round6(peak_v_t),
            peak_total_bucket_mbps: peak_tot,
            min_video_bucket_mbps: min_v,
            zero_video_buckets: zero_buckets,
            avg_keyframe_interval_sec: avg_kf.map(|x| (x * 1e6).round() / 1e6),
            keyframe_times_sec: kf_times,
        })
    }

    pub fn peaks(&self, kind: &str, video_idx: usize, audio_idx: Option<usize>, start_sec: f64, end_sec: f64, bucket_sec: f64, limit: usize, metric_total: bool) -> CoreResult<Vec<PeakItem>> {
        let (_, series) = self.try_view(video_idx, audio_idx, start_sec, end_sec, bucket_sec)?;
        let out = match kind {
            "jump" => find_jumps(&series, limit),
            "fluct" => find_fluctuations(&series, (bucket_sec * 8.0).max(4.0), limit),
            _ => find_top_peaks(&series, limit, (bucket_sec * 3.0).max(3.0), metric_total),
        };
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::analysis::aggregate::CompactPacket;

    fn make_session() -> AnalysisSession {
        let mut accs = vec![StreamAccumulator::new(0, "video".into(), 0.1), StreamAccumulator::new(1, "audio".into(), 0.1)];
        for i in 0..100 {
            let t = i as f64 * 0.1;
            let vbytes = if i == 50 { 0 } else if i % 20 == 0 { 300_000 } else { 50_000 };
            accs[0].push(&CompactPacket { stream_index: 0, codec_type: "video".into(), pts_time: Some(t), dts_time: Some(t - 0.04), size: vbytes, is_keyframe: i % 20 == 0, flags: if i % 20 == 0 { "K_".into() } else { "__".into() } }, TimeBasis::Pts);
            accs[1].push(&CompactPacket { stream_index: 1, codec_type: "audio".into(), pts_time: Some(t), dts_time: Some(t), size: 1600, is_keyframe: false, flags: "__".into() }, TimeBasis::Pts);
        }
        let meta = MediaMetadata {
            file_path: "x.mp4".into(), file_name: "x.mp4".into(), file_size_bytes: 10_000_000, format_name: Some("mp4".into()), format_long_name: None,
            container_duration_sec: Some(10.0), container_reported_bit_rate: None, file_avg_mbps_from_bytes: Some(8.0), format_tags: Default::default(),
            video_streams: vec![], audio_streams: vec![], other_stream_count: 0, default_video_index: Some(0), default_audio_index: Some(1), warnings: vec![],
        };
        AnalysisSession::from_accumulators(accs, meta, TimeBasis::Pts, vec![], 0.0, 10.0)
    }

    #[test]
    fn fractional_origin_and_tail_never_lose_or_double_count_bytes() {
        // Simulate negative B-frame DTS origin -0.0667 and non-integer stream end 10.067s.
        let fine = 0.1f64;
        let min_ts = -0.0667f64;
        let origin_idx = (min_ts / fine).floor() as i64; // -1 -> origin -0.1
        let origin_sec = origin_idx as f64 * fine;
        let mut accs = vec![StreamAccumulator::new(0, "video".into(), fine)];
        let mut expected_total = 0u64;
        for i in 0..102 {
            let t = -0.0667 + i as f64 * 0.0987; // irregular VFR times including negative start
            let sz = 1000 + (i * 37 % 500) as u64;
            expected_total += sz;
            accs[0].push(&CompactPacket { stream_index: 0, codec_type: "video".into(), pts_time: Some(t), dts_time: Some(t - 0.03), size: sz, is_keyframe: i % 20 == 0, flags: "__".into() }, TimeBasis::Pts);
        }
        let max_rel_end = accs[0].fine.keys().next_back().map(|i| (*i - origin_idx + 1) as f64 * fine).unwrap();
        let meta = MediaMetadata {
            file_path: "v.mkv".into(), file_name: "v.mkv".into(), file_size_bytes: 10_000_000, format_name: Some("mkv".into()), format_long_name: None,
            container_duration_sec: Some(10.067), container_reported_bit_rate: None, file_avg_mbps_from_bytes: None, format_tags: Default::default(),
            video_streams: vec![], audio_streams: vec![], other_stream_count: 0, default_video_index: Some(0), default_audio_index: None, warnings: vec![],
        };
        let dur = 10.067f64.max(max_rel_end).max(fine);
        let s = AnalysisSession::from_accumulators(accs, meta, TimeBasis::Pts, vec![], origin_sec, dur);
        for req in [0.1, 0.5, 1.0, 2.0] {
            let (_, view) = s.view(0, None, 0.0, dur, req);
            assert_eq!(view.iter().map(|b| b.video_bytes).sum::<u64>(), expected_total, "exact byte conservation failed at req={req}");
        }
    }

    #[test]
    fn byte_conservation_across_bucket_widths_and_exact_interval_avg() {
        let s = make_session();
        let (_, b1) = s.view(0, Some(1), 0.0, 10.0, 1.0);
        let (_, b05) = s.view(0, Some(1), 0.0, 10.0, 0.5);
        let sum1: u64 = b1.iter().map(|b| b.video_bytes).sum();
        let sum05: u64 = b05.iter().map(|b| b.video_bytes).sum();
        assert_eq!(sum1, sum05, "bucket width changes must conserve exact video bytes");
        assert_eq!(b05.len(), 20);
        assert_eq!(b1.len(), 10);

        let st = s.interval_stats(0, Some(1), 2.0, 5.0, 1.0).unwrap();
        assert_eq!(st.duration_sec, 3.0);
        assert!((st.video_avg_mbps - (st.video_bytes as f64 * 8.0 / 3.0 / 1e6)).abs() < 1e-12);
        assert!((st.total_avg_mbps - (st.video_avg_mbps + st.audio_avg_kbps / 1000.0)).abs() < 1e-12);
    }
}
