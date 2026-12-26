import type { PeakItem, ViewBucket } from '../../types/media';

export function formatClock(seconds: number, decimals = 1): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const m = Math.floor(safe / 60);
  const s = safe - m * 60;
  const sStr = decimals <= 0
    ? String(Math.floor(s + 1e-9)).padStart(2, '0')
    : s.toFixed(decimals).padStart(3 + decimals, '0');
  return `${String(m).padStart(2, '0')}:${sStr}`;
}

export function formatMbps(mbps: number): string {
  if (!Number.isFinite(mbps)) return '—';
  if (mbps > 0 && mbps < 0.1) return `${(mbps * 1000).toFixed(0)} kbps`;
  return `${mbps.toFixed(2)} Mbps`;
}

/** Adaptive Y-axis tick label so very low-bitrate streams (e.g. 4 kbps = 0.004 Mbps) never collapse to all-zero labels. */
export function formatAxisMbps(v: number): string {
  if (!Number.isFinite(v)) return '';
  if (Math.abs(v) < 1e-9) return '0';
  const a = Math.abs(v);
  if (a >= 100) return String(Math.round(v));
  if (a >= 10) return String(+v.toFixed(1));
  if (a >= 1) return String(+v.toFixed(2));
  return String(+v.toFixed(4));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return '—';
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(2)} MB`;
  if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

export function formatBytesParts(bytes: number): { value: string; unit: string } {
  if (bytes >= 1e6) return { value: (bytes / 1e6).toFixed(1), unit: 'MB' };
  if (bytes >= 1e3) return { value: (bytes / 1e3).toFixed(1), unit: 'KB' };
  return { value: String(Math.round(bytes)), unit: 'B' };
}

export function computeGapRuns(buckets: ViewBucket[]): Array<{ start: number; end: number }> {
  const runs: Array<{ start: number; end: number }> = [];
  let cur: { start: number; end: number } | null = null;
  for (const b of buckets) {
    if (b.videoBytes === 0 && b.videoGap) {
      if (cur && Math.abs(cur.end - b.start) < Math.max(1e-3, b.duration * 0.1)) {
        cur.end = b.end;
      } else {
        if (cur) runs.push(cur);
        cur = { start: b.start, end: b.end };
      }
    } else if (cur) {
      runs.push(cur);
      cur = null;
    }
  }
  if (cur) runs.push(cur);
  return runs;
}

export function snapRangeToBuckets(buckets: ViewBucket[], rawStart: number, rawEnd: number, duration: number): { start: number; end: number } {
  if (!buckets.length) return { start: 0, end: Math.max(0.01, duration) };
  const lo = Math.max(0, Math.min(rawStart, rawEnd));
  const hi = Math.min(duration, Math.max(rawStart, rawEnd));
  let start = lo;
  let end = hi;
  for (const b of buckets) {
    if (b.start <= lo + 1e-9 && lo < b.end - 1e-9) { start = b.start; break; }
  }
  for (const b of buckets) {
    if (b.start < hi - 1e-9 && hi <= b.end + 1e-6) { end = b.end; }
  }
  if (hi >= duration - 1e-6) end = duration;
  if (end <= start) end = Math.min(duration, start + buckets[0].duration);
  return { start: +start.toFixed(6), end: +end.toFixed(6) };
}

export function niceTimeStep(spanSec: number): number {
  const steps = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 180, 300, 600];
  for (const s of steps) if (spanSec / s <= 7) return s;
  return 600;
}

export function peaksToVisibleMarkers(peaks: PeakItem[], maxCount = 4): PeakItem[] {
  return peaks.slice(0, maxCount).map((p) => ({ ...p }));
}
