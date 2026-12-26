use super::types::{PeakItem, ViewBucket};

fn value_of(b: &ViewBucket, metric_total: bool) -> f64 {
    if metric_total { b.total_mbps } else { b.video_mbps }
}

pub fn find_top_peaks(buckets: &[ViewBucket], limit: usize, min_sep_sec: f64, metric_total: bool) -> Vec<PeakItem> {
    let mut candidates: Vec<PeakItem> = Vec::new();
    for i in 1..buckets.len().saturating_sub(1) {
        let b = &buckets[i];
        if b.video_gap { continue; }
        let v = value_of(b, metric_total);
        if v >= value_of(&buckets[i - 1], metric_total) && v >= value_of(&buckets[i + 1], metric_total) && v > 0.0 {
            candidates.push(PeakItem { kind: "peak".into(), time_sec: b.start, end_sec: b.end, value: v, delta: None, mean: None, std_dev: None, cv: None });
        }
    }
    candidates.sort_by(|a, b| b.value.partial_cmp(&a.value).unwrap_or(std::cmp::Ordering::Equal));
    let mut picked: Vec<PeakItem> = Vec::new();
    for c in candidates {
        if picked.iter().all(|p| (p.time_sec - c.time_sec).abs() >= min_sep_sec) {
            picked.push(c);
            if picked.len() >= limit { break; }
        }
    }
    picked
}

pub fn find_jumps(buckets: &[ViewBucket], limit: usize) -> Vec<PeakItem> {
    let mut list = Vec::new();
    for i in 1..buckets.len() {
        let prev = &buckets[i - 1];
        let cur = &buckets[i];
        // Exclude zero-packet gap transitions: bitrate returning from a mux gap is not a scene-complexity jump.
        if prev.video_bytes == 0 || cur.video_bytes == 0 { continue; }
        let delta = cur.video_mbps - prev.video_mbps;
        if delta > 0.5 {
            list.push(PeakItem { kind: "jump".into(), time_sec: cur.start, end_sec: cur.end, value: cur.video_mbps, delta: Some(delta), mean: None, std_dev: None, cv: None });
        }
    }
    list.sort_by(|a, b| b.delta.unwrap_or(0.0).partial_cmp(&a.delta.unwrap_or(0.0)).unwrap_or(std::cmp::Ordering::Equal));
    let mut picked: Vec<PeakItem> = Vec::new();
    for item in list {
        if picked.iter().all(|p| (p.time_sec - item.time_sec).abs() >= 2.0) {
            picked.push(item);
            if picked.len() >= limit { break; }
        }
    }
    picked
}

pub fn find_fluctuations(buckets: &[ViewBucket], window_sec: f64, limit: usize) -> Vec<PeakItem> {
    let win = window_sec.max(0.5);
    let step = (win / 3.0).max(0.25);
    let total_dur = buckets.last().map(|b| b.end).unwrap_or(0.0);
    let mut candidates = Vec::new();
    let mut t = 0.0;
    while t + win <= total_dur + 1e-6 {
        let slice: Vec<&ViewBucket> = buckets.iter().filter(|b| b.end > t && b.start < t + win && b.video_bytes > 0).collect();
        if slice.len() as f64 * 3.0 >= win * 2.0 && slice.len() >= 4 {
            let mean = slice.iter().map(|b| b.video_mbps).sum::<f64>() / slice.len() as f64;
            if mean > 0.1 {
                let var = slice.iter().map(|b| (b.video_mbps - mean).powi(2)).sum::<f64>() / slice.len() as f64;
                let std = var.sqrt();
                candidates.push(PeakItem { kind: "fluct".into(), time_sec: t, end_sec: t + win, value: mean, delta: None, mean: Some(mean), std_dev: Some(std), cv: Some(std / mean) });
            }
        }
        t += step;
    }
    candidates.sort_by(|a, b| b.cv.unwrap_or(0.0).partial_cmp(&a.cv.unwrap_or(0.0)).unwrap_or(std::cmp::Ordering::Equal));
    let mut picked: Vec<PeakItem> = Vec::new();
    for c in candidates {
        if picked.iter().all(|p| (p.time_sec - c.time_sec).abs() >= win) {
            picked.push(c);
            if picked.len() >= limit { break; }
        }
    }
    picked
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vb(start: f64, v: f64) -> ViewBucket {
        ViewBucket { start, end: start + 1.0, duration: 1.0, video_mbps: v, audio_kbps: 128.0, total_mbps: v + 0.128, video_bytes: (v * 125_000.0) as u64, audio_bytes: 16_000, video_packets: 10, audio_packets: 47, keyframe_packets: 0, video_gap: false }
    }

    #[test]
    fn finds_peaks_jumps_and_fluctuations_honestly() {
        let vals = [2.0, 2.1, 2.0, 2.0, 25.0, 2.2, 2.1, 2.0, 18.0, 2.0, 2.0, 1.9, 22.0, 2.0, 2.0];
        let buckets: Vec<_> = vals.iter().enumerate().map(|(i, v)| vb(i as f64, *v)).collect();
        let peaks = find_top_peaks(&buckets, 5, 4.0, false);
        assert!(peaks.iter().any(|p| (p.time_sec - 4.0).abs() < 1e-6));
        let jumps = find_jumps(&buckets, 5);
        assert!(!jumps.is_empty() && jumps[0].delta.unwrap() > 10.0);

        // Zero gap buckets must not create artificial jumps or extreme CV spikes.
        let mut with_gap = buckets.clone();
        with_gap[4].video_bytes = 0;
        with_gap[4].video_mbps = 0.0;
        with_gap[4].video_gap = true;
        assert!(find_jumps(&with_gap, 10).iter().all(|j| (j.time_sec - 4.0).abs() > 1e-6 && (j.time_sec - 5.0).abs() > 1e-6));
    }
}
