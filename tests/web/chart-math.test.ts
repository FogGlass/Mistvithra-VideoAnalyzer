import test from 'node:test';
import assert from 'node:assert/strict';
import { computeGapRuns, formatAxisMbps, formatClock, niceTimeStep, snapRangeToBuckets } from '../../src/features/analysis/chartMath.ts';
import type { ViewBucket } from '../../src/types/media.ts';

function b(i: number, step: number, gap = false): ViewBucket {
  const start = +(i * step).toFixed(6);
  return { start, end: +(start + step).toFixed(6), duration: step, videoMbps: gap ? 0 : 5, audioKbps: 128, totalMbps: 5.128, videoBytes: gap ? 0 : 625000, audioBytes: 16000, videoPackets: 10, audioPackets: 47, keyframePackets: 0, videoGap: gap };
}

test('computeGapRuns merges contiguous zero-byte buckets only', () => {
  const arr = [b(0, 1), b(1, 1, true), b(2, 1, true), b(3, 1), b(4, 1, true), b(5, 1)];
  const runs = computeGapRuns(arr);
  assert.deepEqual(runs, [{ start: 1, end: 3 }, { start: 4, end: 5 }]);
});

test('snapRangeToBuckets aligns bounds and handles inverted drag', () => {
  const buckets = Array.from({ length: 20 }, (_, i) => b(i, 0.5));
  assert.deepEqual(snapRangeToBuckets(buckets, 4.26, 1.11, 10), { start: 1.0, end: 4.5 });
});

test('niceTimeStep and formatClock produce clean ticks', () => {
  assert.equal(niceTimeStep(600), 120);
  assert.equal(formatClock(83.25, 2), '01:23.25');
  assert.equal(formatClock(600, 0), '10:00');
});

test('formatAxisMbps keeps sub-0.01 Mbps ticks distinct and strips trailing zeros', () => {
  assert.equal(formatAxisMbps(0), '0');
  const ticks = [0, 0.004, 0.008].map(formatAxisMbps);
  assert.equal(new Set(ticks).size, 3);
  assert.deepEqual(ticks, ['0', '0.004', '0.008']);
  assert.equal(formatAxisMbps(12.5), '12.5');
  assert.equal(formatAxisMbps(125.4), '125');
});
