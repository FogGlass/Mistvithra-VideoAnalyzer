/*
 * Deterministic sample model + pure bitrate math for the Stage-2 visual preview.
 * Explicitly NOT output from FFprobe; every surface consuming it must label it as sample data.
 * Works as a browser global (VADemoData) and in Node (module.exports) for unit tests.
 */
(function (root) {
  'use strict';

  const BASE_BUCKET_SEC = 0.1;
  const DURATION_SEC = 600;

  const PROFILES = [
    {
      id: 'sample-hevc-hdr',
      name: 'demo_4k60_hdr_bitrate_sample.mkv',
      sizeLabel: '624.8 MB（示意）',
      container: 'Matroska (.mkv)',
      codec: 'HEVC Main 10',
      resolution: '3840×2160',
      fps: '59.94 fps VFR',
      pixFmt: 'yuv420p10le',
      color: 'BT.2020 / PQ（示意参数）',
      audioCodec: 'AAC-LC',
      audioKbps: 128,
      sampleRate: '48 kHz',
      channels: '2 ch 立体声',
      containerOverhead: 0.019,
      seed: 20261226,
      regimeScale: 1,
    },
    {
      id: 'sample-screen-h264',
      name: 'demo_1080p_screencast_vbr.mp4',
      sizeLabel: '186.4 MB（示意）',
      container: 'MP4',
      codec: 'H.264 High',
      resolution: '1920×1080',
      fps: '30 fps 恒定（含场景突变）',
      pixFmt: 'yuv420p',
      color: 'BT.709（示意参数）',
      audioCodec: 'AAC-LC',
      audioKbps: 160,
      sampleRate: '48 kHz',
      channels: '2 ch 立体声',
      containerOverhead: 0.014,
      seed: 90210,
      regimeScale: 0.52,
    },
    {
      id: 'sample-vfr-phone',
      name: 'demo_vfr_phone_clip_hevc.mov',
      sizeLabel: '98.7 MB（示意）',
      container: 'QuickTime / MOV',
      codec: 'HEVC Main',
      resolution: '1920×1080',
      fps: '23.8–60 fps VFR',
      pixFmt: 'yuv420p',
      color: 'BT.709（示意参数）',
      audioCodec: 'AAC-LC',
      audioKbps: 128,
      sampleRate: '48 kHz',
      channels: '1 ch 单声道',
      containerOverhead: 0.022,
      seed: 77123,
      regimeScale: 0.38,
    },
  ];

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function regimeBpsMbps(t, scale) {
    let base;
    if (t < 30) base = 3.2 + (t / 30) * 2.2;
    else if (t < 95) base = 4.2 + 0.5 * Math.sin(t * 0.11);
    else if (t < 170) base = 10.5 + 2.2 * Math.sin(t * 0.23) + 1.2 * Math.cos(t * 0.71);
    else if (t < 235) base = 2.4 + 0.6 * Math.sin(t * 0.17);
    else if (t < 330) base = 22.0 + 5.0 * Math.sin(t * 0.19) + 3.0 * Math.sin(t * 0.83);
    else if (t < 430) base = 8.4 + 1.8 * Math.sin(t * 0.07);
    else if (t < 520) base = 18.5 + 6.5 * Math.sin(t * 0.31) + 2.5 * Math.cos(t * 1.13);
    else base = Math.max(1.6, 6.2 - (t - 520) * 0.055);
    return base * scale;
  }

  function generateMaster(profileId) {
    const profile = PROFILES.find((p) => p.id === profileId) || PROFILES[0];
    const rand = mulberry32(profile.seed);
    const count = Math.round(DURATION_SEC / BASE_BUCKET_SEC);
    const master = new Array(count);

    // Non-uniform GOP lengths (VFR + encoder scene-cut decisions), seconds.
    const keyTimes = [];
    let k = 0.42;
    while (k < DURATION_SEC) {
      keyTimes.push(k);
      k += 1.96 + (rand() - 0.5) * 0.28;
    }
    let keyCursor = 0;

    // Video PTS forward discontinuity: playback seconds [182.0, 184.4) have no video packets.
    const gapStart = 182.0;
    const gapEnd = 184.4;

    for (let i = 0; i < count; i += 1) {
      const t = +(i * BASE_BUCKET_SEC).toFixed(4);
      const end = +((i + 1) * BASE_BUCKET_SEC).toFixed(4);
      const mid = t + BASE_BUCKET_SEC / 2;
      const inGap = mid >= gapStart && mid < gapEnd;

      while (keyCursor < keyTimes.length && keyTimes[keyCursor] < t - 0.05) keyCursor += 1;
      let isKey = false;
      if (keyCursor < keyTimes.length && keyTimes[keyCursor] >= t && keyTimes[keyCursor] < end) {
        isKey = true;
        keyCursor += 1;
      }

      const baseMbps = regimeBpsMbps(mid, profile.regimeScale);
      const jitter = 0.86 + rand() * 0.28;
      const sceneCutBurst = rand() < 0.0045 ? 1.9 + rand() * 1.6 : 1.0;
      // In a 0.1s bucket an I-frame packet adds an isolated burst over the P/B baseline.
      const keyMultiplier = isKey ? 3.1 + rand() * 0.8 : 1.0;
      const videoBps = inGap ? 0 : baseMbps * 1e6 * jitter * sceneCutBurst * keyMultiplier;
      const videoBytes = Math.round((videoBps * BASE_BUCKET_SEC) / 8);

      // Approximate packet count from simulated frame cadence (VFR-aware).
      const fpsLocal = profile.id === 'sample-vfr-phone'
        ? 30 + 25 * Math.sin(mid * 0.05)
        : profile.id === 'sample-screen-h264'
          ? 30
          : 59.94;
      const frameCountInBucket = Math.max(1, Math.round((fpsLocal * BASE_BUCKET_SEC)));
      const videoPackets = inGap ? 0 : frameCountInBucket + 5 + Math.floor(rand() * 10); // PES/access-unit sub-packets approximation

      // Audio: AAC frames ~21.33ms, nearly CBR; audio continues across the video PTS gap.
      const audioBytesExact = (profile.audioKbps * 1000 * BASE_BUCKET_SEC) / 8;
      const audioJitter = (rand() - 0.5) * 0.012;
      const audioBytes = Math.round(audioBytesExact * (1 + audioJitter));
      const audioPackets = 4 + (i % 5 === 0 ? 1 : 0); // ~4.69 AAC frames per 100ms bucket

      master[i] = {
        index: i,
        pts: t,
        endPts: end,
        reorderOffset: basisReorderOffset(i, rand),
        videoBytes,
        audioBytes,
        videoPackets,
        audioPackets,
        keyframePackets: inGap || !isKey ? 0 : 1,
        gap: inGap,
      };
    }
    return { profile, duration: DURATION_SEC, baseBucketSec: BASE_BUCKET_SEC, master };
  }

  function basisReorderOffset(index, rand) {
    // Deterministic small decode-vs-presentation reorder offsets (0.1s–0.3s) for DTS comparison.
    return ((index % 7 === 0 ? 3 : index % 3 === 0 ? 2 : 1) * 0.1) + (rand() * 0.0001);
  }

  function aggregateBuckets(sample, bucketSec, basis) {
    const sec = Number(bucketSec);
    if (!(sec > 0)) throw new Error('bucketSec must be > 0');
    const duration = sample.duration;
    const count = Math.ceil(duration / sec);
    const buckets = new Array(count);
    for (let i = 0; i < count; i += 1) {
      const start = +(i * sec).toFixed(6);
      const end = +Math.min(duration, (i + 1) * sec).toFixed(6);
      buckets[i] = {
        index: i,
        start,
        end,
        duration: end - start,
        videoBytes: 0,
        audioBytes: 0,
        videoPackets: 0,
        audioPackets: 0,
        keyframePackets: 0,
        unassignedPackets: 0,
        gapVideo: false,
      };
    }

    for (const m of sample.master) {
      const audioIdx = Math.min(count - 1, Math.floor(m.pts / sec));
      buckets[audioIdx].audioBytes += m.audioBytes;
      buckets[audioIdx].audioPackets += m.audioPackets;

      const videoTime = basis === 'dts' ? Math.max(0, m.pts - m.reorderOffset) : m.pts;
      const videoIdx = Math.min(count - 1, Math.floor(videoTime / sec));
      buckets[videoIdx].videoBytes += m.videoBytes;
      buckets[videoIdx].videoPackets += m.videoPackets;
      buckets[videoIdx].keyframePackets += m.keyframePackets;
    }

    for (const b of buckets) {
      b.videoMbps = (b.videoBytes * 8) / (b.duration * 1e6);
      b.audioKbps = (b.audioBytes * 8) / (b.duration * 1e3);
      b.totalMbps = b.videoMbps + b.audioKbps / 1000;
      b.gapVideo = b.videoBytes === 0 && b.start >= 182.0 && b.start < 184.4;
    }
    return buckets;
  }

  function statsForBuckets(buckets) {
    let durationSec = 0;
    let videoBytes = 0;
    let audioBytes = 0;
    let videoPackets = 0;
    let audioPackets = 0;
    let keyframePackets = 0;
    let maxVideoMbps = -1;
    let maxVideoTime = 0;
    let maxTotalMbps = -1;
    let maxTotalTime = 0;
    let minNonGapVideoMbps = Infinity;
    let zeroVideoBuckets = 0;

    for (const b of buckets) {
      durationSec += b.duration;
      videoBytes += b.videoBytes;
      audioBytes += b.audioBytes;
      videoPackets += b.videoPackets;
      audioPackets += b.audioPackets;
      keyframePackets += b.keyframePackets;
      if (b.videoMbps > maxVideoMbps) {
        maxVideoMbps = b.videoMbps;
        maxVideoTime = b.start;
      }
      if (b.totalMbps > maxTotalMbps) {
        maxTotalMbps = b.totalMbps;
        maxTotalTime = b.start;
      }
      if (b.videoBytes > 0 && b.videoMbps < minNonGapVideoMbps) minNonGapVideoMbps = b.videoMbps;
      if (b.videoBytes === 0) zeroVideoBuckets += 1;
    }

    const videoAvgMbps = durationSec > 0 ? (videoBytes * 8) / (durationSec * 1e6) : 0;
    const audioAvgKbps = durationSec > 0 ? (audioBytes * 8) / (durationSec * 1e3) : 0;
    const totalAvgMbps = videoAvgMbps + audioAvgKbps / 1000;
    return {
      bucketCount: buckets.length,
      durationSec,
      videoBytes,
      audioBytes,
      totalBytes: videoBytes + audioBytes,
      videoPackets,
      audioPackets,
      totalPackets: videoPackets + audioPackets,
      keyframePackets,
      videoAvgMbps,
      audioAvgKbps,
      totalAvgMbps,
      maxVideoMbps: Math.max(0, maxVideoMbps),
      maxVideoTime,
      maxTotalMbps: Math.max(0, maxTotalMbps),
      maxTotalTime,
      minVideoMbps: Number.isFinite(minNonGapVideoMbps) ? minNonGapVideoMbps : 0,
      zeroVideoBuckets,
      avgGopSec: keyframePackets > 1 ? durationSec / keyframePackets : 0,
    };
  }

  function findTopPeaks(buckets, limit, minSeparationSec, metric) {
    const valueOf = (b) => (metric === 'total' ? b.totalMbps : b.videoMbps);
    const candidates = [];
    for (let i = 1; i < buckets.length - 1; i += 1) {
      const v = valueOf(buckets[i]);
      if (buckets[i].gapVideo) continue;
      if (v >= valueOf(buckets[i - 1]) && v >= valueOf(buckets[i + 1])) {
        candidates.push({ time: buckets[i].start, end: buckets[i].end, value: v, index: i, kind: 'peak' });
      }
    }
    candidates.sort((a, b) => b.value - a.value);
    const picked = [];
    const separation = minSeparationSec || 4;
    for (const c of candidates) {
      if (picked.every((p) => Math.abs(p.time - c.time) >= separation)) {
        picked.push(c);
        if (picked.length >= (limit || 8)) break;
      }
    }
    return picked.sort((a, b) => b.value - a.value);
  }

  function findJumps(buckets, limit) {
    const list = [];
    for (let i = 1; i < buckets.length; i += 1) {
      const prev = buckets[i - 1];
      const cur = buckets[i];
      if (prev.gapVideo || cur.gapVideo) continue;
      const delta = cur.videoMbps - prev.videoMbps;
      if (delta > 0.8) {
        list.push({
          time: cur.start,
          end: cur.end,
          value: cur.videoMbps,
          delta,
          kind: 'jump',
          index: i,
        });
      }
    }
    list.sort((a, b) => b.delta - a.delta);
    const picked = [];
    for (const item of list) {
      if (picked.every((p) => Math.abs(p.time - item.time) >= 2)) {
        picked.push(item);
        if (picked.length >= (limit || 8)) break;
      }
    }
    return picked;
  }

  function findFluctuations(buckets, windowSec, limit) {
    const win = windowSec || 6;
    const step = Math.max(0.5, win / 3);
    const candidates = [];
    const duration = buckets.length ? buckets[buckets.length - 1].end : 0;
    for (let t = 0; t + win <= duration + 1e-6; t += step) {
      const slice = buckets.filter((b) => b.end > t && b.start < t + win && !b.gapVideo);
      if (slice.length < 4) continue;
      const mean = slice.reduce((acc, b) => acc + b.videoMbps, 0) / slice.length;
      if (mean < 1) continue;
      const variance = slice.reduce((acc, b) => acc + Math.pow(b.videoMbps - mean, 2), 0) / slice.length;
      const std = Math.sqrt(variance);
      candidates.push({ start: +t.toFixed(3), end: +(t + win).toFixed(3), time: +t.toFixed(3), value: mean, mean, std, cv: std / mean, kind: 'fluct' });
    }
    candidates.sort((a, b) => b.cv - a.cv);
    const picked = [];
    for (const c of candidates) {
      if (picked.every((p) => Math.abs(p.start - c.start) >= win)) {
        picked.push(c);
        if (picked.length >= (limit || 8)) break;
      }
    }
    return picked;
  }

  function snapRangeToBuckets(buckets, rawStart, rawEnd, duration) {
    if (!buckets.length) return { start: 0, end: duration };
    const lo = Math.max(0, Math.min(rawStart, rawEnd));
    const hi = Math.min(duration, Math.max(rawStart, rawEnd));
    let start = lo;
    let end = hi;
    for (const b of buckets) {
      if (b.start <= lo && lo < b.end) { start = b.start; break; }
    }
    for (const b of buckets) {
      if (b.start < hi && hi <= b.end + 1e-6) { end = b.end; }
    }
    if (hi >= duration - 1e-6) end = duration;
    if (end <= start) end = Math.min(duration, start + buckets[0].duration);
    return { start: +start.toFixed(4), end: +end.toFixed(4) };
  }

  function formatClock(seconds, decimals) {
    const safe = Math.max(0, Number(seconds) || 0);
    const m = Math.floor(safe / 60);
    const s = safe - m * 60;
    const d = decimals === undefined ? 1 : decimals;
    const sStr = d === 0 ? String(Math.floor(s)).padStart(2, '0') : s.toFixed(d).padStart(3 + d, '0');
    return `${String(m).padStart(2, '0')}:${sStr}`;
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes)) return '—';
    if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
    if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(2)} MB`;
    if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(1)} KB`;
    return `${Math.round(bytes)} B`;
  }

  function formatMbps(mbps) {
    if (!Number.isFinite(mbps)) return '—';
    if (mbps > 0 && mbps < 0.1) return `${(mbps * 1000).toFixed(0)} kbps`;
    return `${mbps.toFixed(2)} Mbps`;
  }

  const api = {
    PROFILES,
    BASE_BUCKET_SEC,
    DURATION_SEC,
    generateMaster,
    aggregateBuckets,
    statsForBuckets,
    findTopPeaks,
    findJumps,
    findFluctuations,
    snapRangeToBuckets,
    formatClock,
    formatBytes,
    formatMbps,
  };

  root.VADemoData = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
