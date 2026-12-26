import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const D = require('../preview/demo-data.js');

for (const profile of D.PROFILES) {
  const s1 = D.generateMaster(profile.id);
  const s2 = D.generateMaster(profile.id);
  assert.deepEqual(s1.master, s2.master, `${profile.id}: generation must be deterministic`);

  const b01 = D.aggregateBuckets(s1, 0.1, 'pts');
  const b1 = D.aggregateBuckets(s1, 1, 'pts');
  const b5 = D.aggregateBuckets(s1, 5, 'pts');
  assert.equal(b01.length, 6000);
  assert.equal(b1.length, 600);
  assert.equal(b5.length, 120);

  const sum = (arr, key) => arr.reduce((acc, b) => acc + b[key], 0);
  assert.equal(sum(b01, 'videoBytes'), sum(b1, 'videoBytes'), '1s aggregation must conserve video bytes');
  assert.equal(sum(b1, 'videoBytes'), sum(b5, 'videoBytes'), '5s aggregation must conserve video bytes');
  assert.equal(sum(b01, 'audioBytes'), sum(b1, 'audioBytes'), 'aggregation must conserve audio bytes');
  assert.equal(sum(b01, 'keyframePackets'), sum(b1, 'keyframePackets'), 'aggregation must conserve keyframes');

  // Exact bitrate formula: sum(bytes) * 8 / duration_seconds.
  const slice = b1.slice(100, 130);
  const st = D.statsForBuckets(slice);
  const expectedVideoAvg = sum(slice, 'videoBytes') * 8 / 30 / 1e6;
  assert.ok(Math.abs(st.videoAvgMbps - expectedVideoAvg) < 1e-12, 'interval average must equal bytes*8/time');
  assert.ok(st.minVideoMbps > 0, 'min excludes intentional zero-packet gap buckets and is reported separately');

  // Video PTS forward discontinuity must affect video packets, not audio packets.
  const gapBucket = b1[182];
  assert.equal(gapBucket.videoBytes, 0);
  assert.ok(gapBucket.audioBytes > 1500, 'audio continues during video gap');
  assert.ok(gapBucket.audioKbps > profile.audioKbps * 0.94 && gapBucket.audioKbps < profile.audioKbps * 1.06, `audio should stay near ${profile.audioKbps} kbps, got ${gapBucket.audioKbps}`);

  // DTS basis shifts peak placement earlier on average without losing bytes.
  const dts = D.aggregateBuckets(s1, 1, 'dts');
  assert.equal(sum(dts, 'videoBytes'), sum(b1, 'videoBytes'), 'DTS rebucketing must also conserve bytes');
}

// Bucket-boundary snapping for exact preview selection stats.
const master = D.generateMaster('sample-hevc-hdr');
const buckets = D.aggregateBuckets(master, 0.5, 'pts');
const snapped = D.snapRangeToBuckets(buckets, 10.26, 22.11, master.duration);
assert.equal(snapped.start, 10.0);
assert.equal(snapped.end, 22.5);

// Peak, jump and fluctuation finders return domain-valid, non-duplicate locations.
const peaks = D.findTopPeaks(buckets, 8, 4, 'video');
assert.ok(peaks.length >= 5 && peaks.length <= 8);
for (let i = 0; i < peaks.length; i += 1) {
  assert.ok(peaks[i].time >= 0 && peaks[i].time < master.duration);
  if (i > 0) assert.ok(peaks[i - 1].value >= peaks[i].value, 'peaks sorted by value desc');
  for (let j = i + 1; j < peaks.length; j += 1) {
    assert.ok(Math.abs(peaks[i].time - peaks[j].time) >= 4, 'peaks respect minimum separation');
  }
}
const jumps = D.findJumps(buckets, 8);
assert.ok(jumps.length >= 5, 'detects abrupt bitrate increases');
const flucts = D.findFluctuations(buckets, 6, 6);
assert.ok(flucts.length >= 3, 'detects high-variation windows');
for (const f of flucts) assert.ok(f.end > f.start && f.cv > 0);

console.log('demo-data unit tests PASSED: determinism, byte conservation across bucket widths, VFR/gap handling, DTS rebucketing, exact interval average formula, peak/jump/fluctuation detection.');
