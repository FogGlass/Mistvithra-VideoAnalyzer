use std::collections::BTreeMap;

use super::types::TimeBasis;

#[derive(Debug, Clone, Default)]
pub struct BucketAcc {
    pub bytes: u64,
    pub packets: u64,
    pub keyframes: u64,
}

#[derive(Debug, Clone)]
pub struct CompactPacket {
    pub stream_index: usize,
    pub codec_type: String,
    pub pts_time: Option<f64>,
    pub dts_time: Option<f64>,
    pub size: u64,
    pub is_keyframe: bool,
    pub flags: String,
}

impl CompactPacket {
    /// Parse FFprobe `-of compact=p=0` output (`key=value|key=value|...`) independent of field order.
    pub fn parse_compact_line(line: &str) -> Option<Self> {
        let line = line.trim();
        if line.is_empty() || line.starts_with("stream|") || line.starts_with("packet|") || line.starts_with("format|") { return None; }
        let mut stream_index: Option<usize> = None;
        let mut codec_type = String::new();
        let mut pts_time = None;
        let mut dts_time = None;
        let mut size: u64 = 0;
        let mut flags = String::new();

        for part in line.split('|') {
            let Some((k, v)) = part.split_once('=') else { continue; };
            match k {
                "stream_index" => stream_index = v.parse::<usize>().ok(),
                "codec_type" => codec_type = v.to_string(),
                "pts_time" if v != "N/A" => pts_time = v.parse::<f64>().ok().filter(|x| x.is_finite()),
                "dts_time" if v != "N/A" => dts_time = v.parse::<f64>().ok().filter(|x| x.is_finite()),
                "size" if v != "N/A" => size = v.parse::<u64>().unwrap_or(0),
                "flags" => flags = v.to_string(),
                _ => {}
            }
        }
        let stream_index = stream_index?;
        let is_keyframe = flags.split('K').count() > 1 && flags.contains('K');
        Some(Self { stream_index, codec_type, pts_time, dts_time, size, is_keyframe, flags })
    }

    pub fn timestamp_for(&self, basis: TimeBasis) -> (Option<f64>, bool) {
        match basis {
            TimeBasis::Pts => match self.pts_time {
                Some(t) => (Some(t), false),
                None => (self.dts_time, self.dts_time.is_some()),
            },
            TimeBasis::Dts => match self.dts_time {
                Some(t) => (Some(t), false),
                None => (self.pts_time, self.pts_time.is_some()),
            },
        }
    }
}

/// Per-stream buckets stored in two exact grids (fine + native 1s), keyed by signed index
/// before origin normalization. Never assumes monotonic PTS (B-frame reorder is normal).
#[derive(Debug, Clone)]
pub struct StreamAccumulator {
    pub stream_index: usize,
    pub codec_type: String,
    pub fine_step: f64,
    pub fine: BTreeMap<i64, BucketAcc>,
    pub one_sec: BTreeMap<i64, BucketAcc>,
    pub keyframe_times: Vec<f64>,
    pub packet_count: u64,
    pub byte_count: u64,
    pub fallback_packets: u64,
    pub unassigned_packets: u64,
    pub unassigned_bytes: u64,
    pub min_timestamp: Option<f64>,
    pub last_dts: Option<f64>,
    pub raw_dts_jumps: Vec<(f64, f64)>,
}

impl StreamAccumulator {
    pub fn new(stream_index: usize, codec_type: String, fine_step: f64) -> Self {
        Self {
            stream_index,
            codec_type,
            fine_step,
            fine: BTreeMap::new(),
            one_sec: BTreeMap::new(),
            keyframe_times: Vec::new(),
            packet_count: 0,
            byte_count: 0,
            fallback_packets: 0,
            unassigned_packets: 0,
            unassigned_bytes: 0,
            min_timestamp: None,
            last_dts: None,
            raw_dts_jumps: Vec::new(),
        }
    }

    pub fn push(&mut self, p: &CompactPacket, basis: TimeBasis) {
        self.packet_count += 1;
        self.byte_count += p.size;

        // Detect discontinuities in DTS arrival order so B-frame PTS reorder never triggers false positives.
        if let Some(dts) = p.dts_time {
            if let Some(last) = self.last_dts {
                let delta = dts - last;
                if delta > 2.0 || delta < -0.5 {
                    self.raw_dts_jumps.push((last, delta));
                }
            }
            if self.last_dts.map(|l| dts >= l - 0.001).unwrap_or(true) {
                self.last_dts = Some(dts);
            }
        }

        let (t_opt, used_fallback) = p.timestamp_for(basis);
        if used_fallback { self.fallback_packets += 1; }
        let Some(t) = t_opt.filter(|x| x.is_finite()) else {
            self.unassigned_packets += 1;
            self.unassigned_bytes += p.size;
            return;
        };
        if self.min_timestamp.map(|m| t < m).unwrap_or(true) {
            self.min_timestamp = Some(t);
        }

        let fine_idx = (t / self.fine_step).floor() as i64;
        let one_idx = t.floor() as i64;
        for (map, idx) in [(&mut self.fine, fine_idx), (&mut self.one_sec, one_idx)] {
            let e = map.entry(idx).or_default();
            e.bytes += p.size;
            e.packets += 1;
            if p.is_keyframe { e.keyframes += 1; }
        }
        if p.is_keyframe && self.codec_type == "video" {
            self.keyframe_times.push(t);
        }
    }
}

/// Reusable pure accumulator for unit tests without FFprobe.
#[derive(Debug, Default)]
pub struct BucketAccumulator {
    pub streams: BTreeMap<usize, StreamAccumulator>,
}

impl BucketAccumulator {
    pub fn push(&mut self, stream_kind: &str, fine_step: f64, p: &CompactPacket, basis: TimeBasis) {
        self.streams
            .entry(p.stream_index)
            .or_insert_with(|| StreamAccumulator::new(p.stream_index, stream_kind.to_string(), fine_step))
            .push(p, basis);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_compact_lines_independent_of_order_and_na() {
        let a = CompactPacket::parse_compact_line("size=15360|flags=K_|dts_time=0.000000|pts_time=0.040000|codec_type=video|stream_index=2").unwrap();
        assert_eq!(a.stream_index, 2);
        assert_eq!(a.size, 15360);
        assert!(a.is_keyframe);
        assert_eq!(a.pts_time, Some(0.04));

        let b = CompactPacket::parse_compact_line("stream_index=0|codec_type=audio|size=200|pts_time=N/A|dts_time=N/A|flags=__").unwrap();
        let (t, fb) = b.timestamp_for(TimeBasis::Pts);
        assert!(t.is_none() && !fb);
        let mut sa = StreamAccumulator::new(0, "audio".into(), 0.1);
        sa.push(&b, TimeBasis::Pts);
        assert_eq!(sa.unassigned_packets, 1);
        assert_eq!(sa.unassigned_bytes, 200);
    }

    #[test]
    fn b_frame_pts_reorder_is_not_treated_as_discontinuity() {
        let mut sa = StreamAccumulator::new(0, "video".into(), 0.1);
        // DTS monotonic, PTS jumps back (classic B-frame decode order: I, B, B, P).
        let rows = [(0.00, 0.00), (0.10, 0.03), (0.20, 0.06), (0.30, 0.03)];
        for (dts, pts) in rows {
            sa.push(&CompactPacket { stream_index: 0, codec_type: "video".into(), pts_time: Some(pts), dts_time: Some(dts), size: 1000, is_keyframe: false, flags: "__".into() }, TimeBasis::Pts);
        }
        assert!(sa.raw_dts_jumps.is_empty(), "B-frame PTS reorder must not flag DTS discontinuity");
        let total: u64 = sa.fine.values().map(|b| b.packets).sum();
        assert_eq!(total, 4);
    }
}
