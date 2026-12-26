import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { vaBridge } from '../../api/bridge';
import type { BitrateChartHandle } from '../../components/chart/BitrateChart';
import type {
  AnalysisProgress, AppSettings, FfmpegStatus, FrameAnalysisResult, IntervalStats, PeakItem,
  SessionSummary, TimeBasis, ViewBucket,
} from '../../types/media';
import { coreErrorCode, formatCoreError } from '../../types/media';
import { toast } from '../../components/ui/toastBus';

export type JobStatus = 'idle' | 'running' | 'completed' | 'cancelled' | 'error';
export type FrameScanStatus = 'idle' | 'running' | 'done' | 'cancelled' | 'error';

function uuid(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `job-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function useAnalysisSession(settings: AppSettings, opts?: { onFfmpegMissing?: () => void }) {
  const [ffStatus, setFfStatus] = useState<FfmpegStatus>({ installed: false, verifiedOk: false, selfTestPassed: false });
  const [jobStatus, setJobStatus] = useState<JobStatus>('idle');
  const [progress, setProgress] = useState<AnalysisProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [summary, setSummary] = useState<SessionSummary | null>(null);
  const [sessionJobId, setSessionJobId] = useState<string | null>(null);
  const [cachedSessions, setCachedSessions] = useState<Array<{ jobId: string; summary: SessionSummary }>>([]);
  const [pendingQueue, setPendingQueue] = useState<string[]>([]);

  const [buckets, setBuckets] = useState<ViewBucket[]>([]);
  const [effectiveBucketSec, setEffectiveBucketSec] = useState(1);
  const [bucketSec, setBucketSecState] = useState(settings.bucketWidthSec || 1);
  const [basis, setBasisState] = useState<TimeBasis>('pts');
  const [selectedVideoIndex, setSelectedVideoIndex] = useState<number | undefined>(undefined);
  const [selectedAudioIndex, setSelectedAudioIndex] = useState<number | undefined>(undefined);
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const [intervalStats, setIntervalStats] = useState<IntervalStats | null>(null);
  const [statMetric, setStatMetric] = useState<'video' | 'total'>('video');
  const [visible, setVisible] = useState({ video: true, audio: true, total: false });

  const [viewRange, setViewRange] = useState<{ start: number; end: number }>({ start: 0, end: 0 });
  const [probeBucket, setProbeBucket] = useState<ViewBucket | null>(null);
  const [peakMode, setPeakMode] = useState<'top' | 'jump' | 'fluct'>('top');
  const [peakItems, setPeakItems] = useState<PeakItem[]>([]);
  const [curvePeaks, setCurvePeaks] = useState<PeakItem[]>([]);

  const [frameStatus, setFrameStatus] = useState<FrameScanStatus>('idle');
  const [frameProgress, setFrameProgress] = useState<AnalysisProgress | null>(null);
  const [frameResult, setFrameResult] = useState<FrameAnalysisResult | null>(null);
  const [frameError, setFrameError] = useState<string | null>(null);

  const activeJobRef = useRef<string | null>(null);
  const frameJobRef = useRef<string | null>(null);
  const summaryRef = useRef<SessionSummary | null>(null);
  summaryRef.current = summary;
  const chartRef = useRef<BitrateChartHandle | null>(null);
  const onMissingRef = useRef(opts?.onFfmpegMissing);
  onMissingRef.current = opts?.onFfmpegMissing;
  const queueRef = useRef<string[]>([]);
  const pumpLockRef = useRef(false);
  const lastFilePathRef = useRef<string | null>(null);
  const viewThrottleRef = useRef<number | null>(null);

  const refreshFfmpegStatus = useCallback(async () => {
    const st = await vaBridge.getFfmpegStatus();
    setFfStatus(st);
    return st;
  }, []);

  const refreshCachedSessions = useCallback(async () => {
    const list = await vaBridge.listCachedSessions();
    setCachedSessions(list);
  }, []);

  const startOne = useCallback(async (filePath: string, b: TimeBasis = basis) => {
    const st = await vaBridge.getFfmpegStatus();
    setFfStatus(st);
    if (!st.installed || !st.verifiedOk) {
      onMissingRef.current?.();
      toast('独立 FFmpeg 尚未安装——请先在弹窗中一键下载官方 Release Full Static（不会使用系统 FFmpeg）');
      return;
    }
    const jobId = uuid();
    activeJobRef.current = jobId;
    lastFilePathRef.current = filePath;
    setJobStatus('running');
    setError(null);
    setProgress(null);
    try {
      await vaBridge.startAnalysis({ jobId, filePath, basis: b });
    } catch (e) {
      if (coreErrorCode(e) === 'FFMPEG_MISSING') onMissingRef.current?.();
      setJobStatus('error');
      setError(formatCoreError(e));
      activeJobRef.current = null;
    }
  }, [basis]);

  const pumpQueue = useCallback(() => {
    if (pumpLockRef.current) return;
    if (queueRef.current.length === 0) return;
    pumpLockRef.current = true;
    const next = queueRef.current.shift()!;
    setPendingQueue([...queueRef.current]);
    startOne(next).finally(() => {
      pumpLockRef.current = false;
    });
  }, [startOne]);

  const openFiles = useCallback((paths: string[]) => {
    if (!paths.length) return;
    const first = paths[0];
    const rest = paths.slice(1);
    queueRef.current = rest;
    setPendingQueue(rest);
    void startOne(first);
  }, [startOne]);

  const reloadCurrent = useCallback(() => {
    const p = lastFilePathRef.current || summaryRef.current?.metadata.filePath;
    if (!p) { toast('当前没有可重新加载的视频文件'); return; }
    void startOne(p, basis);
  }, [startOne, basis]);

  const changeBasis = useCallback((nextBasis: TimeBasis) => {
    setBasisState(nextBasis);
    const p = lastFilePathRef.current || summaryRef.current?.metadata.filePath;
    if (p) void startOne(p, nextBasis);
  }, [startOne]);

  const cancelCurrent = useCallback(() => {
    queueRef.current = [];
    setPendingQueue([]);
    if (activeJobRef.current) void vaBridge.cancelAnalysis(activeJobRef.current);
  }, []);

  const pumpQueueRef = useRef(pumpQueue);
  pumpQueueRef.current = pumpQueue;

  // Subscribe exactly once on mount; callbacks read latest state through refs.
  useEffect(() => {
    const unsubs: Array<() => void> = [];
    let disposed = false;
    const track = (u: () => void) => { if (disposed) u(); else unsubs.push(u); };
    (async () => {
      track(await vaBridge.onEvent<AnalysisProgress>('analysis-progress', (p) => {
        if (p.jobId === activeJobRef.current) {
          setProgress(p);
          setJobStatus('running');
        }
      }));
      track(await vaBridge.onEvent<{ jobId: string; summary: SessionSummary }>('analysis-completed', (p) => {
        if (p.jobId !== activeJobRef.current) return;
        activeJobRef.current = null;
        lastFilePathRef.current = p.summary.metadata.filePath;
        setSummary(p.summary);
        setSessionJobId(p.jobId);
        setJobStatus('completed');
        setError(null);
        setProgress(null);
        setSelection(null);
        setSelectedVideoIndex(p.summary.metadata.defaultVideoIndex ?? undefined);
        setSelectedAudioIndex(p.summary.metadata.defaultAudioIndex ?? undefined);
        setViewRange({ start: 0, end: p.summary.durationSec });
        void refreshCachedSessions();
        pumpQueueRef.current();
      }));
      track(await vaBridge.onEvent<{ jobId: string; error: { code: string; message: string } }>('analysis-failed', (p) => {
        if (p.jobId !== activeJobRef.current) return;
        activeJobRef.current = null;
        setJobStatus('error');
        setError(`${p.error.code}: ${p.error.message}`);
        if (p.error.code === 'FFMPEG_MISSING') onMissingRef.current?.();
        pumpQueueRef.current();
      }));
      track(await vaBridge.onEvent<{ jobId: string }>('analysis-cancelled', (p) => {
        if (p.jobId !== activeJobRef.current) return;
        activeJobRef.current = null;
        setJobStatus('cancelled');
        setProgress(null);
        toast('已取消当前分析任务');
        pumpQueueRef.current();
      }));

      track(await vaBridge.onEvent<AnalysisProgress>('frame-scan-progress', (p) => {
        if (p.jobId === frameJobRef.current) setFrameProgress(p);
      }));
      track(await vaBridge.onEvent<{ sessionJobId: string; frameJobId: string; result: FrameAnalysisResult }>('frame-scan-completed', (p) => {
        if (p.frameJobId !== frameJobRef.current) return;
        frameJobRef.current = null;
        setFrameResult(p.result);
        setFrameStatus('done');
        setFrameProgress(null);
        toast(`帧扫描完成：${p.result.frameCount} 帧，${p.result.gops.length} 个 GOP`);
      }));
      track(await vaBridge.onEvent<{ frameJobId: string; cancelled: boolean; error: { message: string } }>('frame-scan-failed', (p) => {
        if (p.frameJobId !== frameJobRef.current) return;
        frameJobRef.current = null;
        setFrameProgress(null);
        if (p.cancelled) { setFrameStatus('cancelled'); toast('帧扫描已取消'); }
        else { setFrameStatus('error'); setFrameError(p.error.message); }
      }));
    })();
    void refreshFfmpegStatus();
    void refreshCachedSessions();
    if (vaBridge.isTauri) void vaBridge.getSettings().then((s) => setBucketSecState(s.bucketWidthSec || 1));

    return () => {
      disposed = true;
      unsubs.forEach((u) => u());
    };
  }, [refreshFfmpegStatus, refreshCachedSessions]);

  // Load view buckets when session / bucket / stream selection changes.
  useEffect(() => {
    if (!sessionJobId || !summary) { setBuckets([]); return; }
    let cancelled = false;
    (async () => {
      try {
        const res = await vaBridge.getViewBuckets({
          jobId: sessionJobId, startSec: 0, endSec: summary.durationSec, bucketSec,
          videoStreamIndex: selectedVideoIndex, audioStreamIndex: selectedAudioIndex,
        });
        if (cancelled) return;
        setBuckets(res.buckets);
        setEffectiveBucketSec(res.effectiveBucketSec);
      } catch (e) {
        if (!cancelled) setError(formatCoreError(e));
      }
    })();
    return () => { cancelled = true; };
  }, [sessionJobId, summary, bucketSec, selectedVideoIndex, selectedAudioIndex]);

  // Exact interval statistics from backend.
  useEffect(() => {
    if (!sessionJobId || !summary) { setIntervalStats(null); return; }
    let cancelled = false;
    const s0 = selection ? selection.start : 0;
    const s1 = selection ? selection.end : summary.durationSec;
    (async () => {
      try {
        const st = await vaBridge.getIntervalStats({
          jobId: sessionJobId, startSec: s0, endSec: s1, bucketSec,
          videoStreamIndex: selectedVideoIndex, audioStreamIndex: selectedAudioIndex,
        });
        if (!cancelled) setIntervalStats(st);
      } catch { /* session may be switching */ }
    })();
    return () => { cancelled = true; };
  }, [sessionJobId, summary, selection, bucketSec, selectedVideoIndex, selectedAudioIndex]);

  // Peaks list & curve markers (debounced for visible range changes).
  useEffect(() => {
    if (!sessionJobId || !summary) { setPeakItems([]); setCurvePeaks([]); return; }
    const t = window.setTimeout(async () => {
      const s0 = viewRange.end > viewRange.start ? viewRange.start : 0;
      const s1 = viewRange.end > viewRange.start ? viewRange.end : summary.durationSec;
      try {
        const [list, top] = await Promise.all([
          vaBridge.getPeaks({
            jobId: sessionJobId, kind: peakMode, startSec: s0, endSec: s1, bucketSec, limit: 14,
            videoStreamIndex: selectedVideoIndex, audioStreamIndex: selectedAudioIndex, metricTotal: statMetric === 'total',
          }),
          vaBridge.getPeaks({
            jobId: sessionJobId, kind: 'top', startSec: s0, endSec: s1, bucketSec, limit: 4,
            videoStreamIndex: selectedVideoIndex, audioStreamIndex: selectedAudioIndex, metricTotal: statMetric === 'total',
          }),
        ]);
        setPeakItems(list);
        setCurvePeaks(top);
      } catch { /* ignore during switch */ }
    }, 140);
    return () => window.clearTimeout(t);
  }, [sessionJobId, summary, peakMode, viewRange, bucketSec, selectedVideoIndex, selectedAudioIndex, statMetric]);

  // Restore cached frame result for session.
  useEffect(() => {
    if (!sessionJobId) { setFrameResult(null); setFrameStatus('idle'); return; }
    void vaBridge.getFrameResult(sessionJobId).then((r) => {
      if (r) { setFrameResult(r); setFrameStatus('done'); }
      else { setFrameResult(null); setFrameStatus('idle'); }
    });
  }, [sessionJobId]);

  const switchCachedSession = useCallback(async (id: string) => {
    try {
      const s = await vaBridge.getSessionSummary(id);
      setSummary(s);
      setSessionJobId(id);
      setJobStatus('completed');
      setError(null);
      setSelection(null);
      setSelectedVideoIndex(s.metadata.defaultVideoIndex ?? undefined);
      setSelectedAudioIndex(s.metadata.defaultAudioIndex ?? undefined);
      setBasisState(s.basis);
      lastFilePathRef.current = s.metadata.filePath;
      setViewRange({ start: 0, end: s.durationSec });
      chartRef.current?.resetZoom();
    } catch (e) { toast(formatCoreError(e)); }
  }, []);

  const setBucketSec = useCallback((sec: number) => {
    setBucketSecState(sec);
    if (vaBridge.isTauri) {
      void vaBridge.getSettings().then((s) => vaBridge.saveSettings({ ...s, bucketWidthSec: sec })).catch(() => {});
    }
  }, []);

  const selectStreamVideo = useCallback((idx: number) => setSelectedVideoIndex(idx), []);
  const selectStreamAudio = useCallback((idx: number) => setSelectedAudioIndex(idx), []);

  const toggleSeries = useCallback((key: 'video' | 'audio' | 'total') => {
    setVisible((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      if (!next.video && !next.audio && !next.total) toast('三条曲线均已隐藏，可通过 V/A/T 或工具栏恢复');
      return next;
    });
  }, []);

  const locatePeak = useCallback((item: PeakItem) => {
    if (!summary) return;
    const start = item.kind === 'fluct' ? item.timeSec : item.kind === 'jump' ? Math.max(0, item.timeSec - bucketSec) : item.timeSec;
    const end = item.kind === 'fluct' ? (item.timeSec + (item.endSec - item.timeSec)) : item.kind === 'jump' ? item.endSec : item.endSec;
    const sel = { start: Math.max(0, +start.toFixed(4)), end: Math.min(summary.durationSec, +end.toFixed(4)) };
    setSelection(sel);
    const span = Math.max(0.1, sel.end - sel.start);
    const pad = Math.max(span * 2.2, 4);
    chartRef.current?.setZoomSeconds(Math.max(0, sel.start - pad), Math.min(summary.durationSec, sel.end + pad));
  }, [summary, bucketSec]);

  const jumpPeak = useCallback(async (direction: 'max' | 'next' | 'prev') => {
    if (!sessionJobId || !summary) return;
    const all = await vaBridge.getPeaks({
      jobId: sessionJobId, kind: 'top', startSec: 0, endSec: summary.durationSec, bucketSec, limit: 50,
      videoStreamIndex: selectedVideoIndex, audioStreamIndex: selectedAudioIndex, metricTotal: statMetric === 'total',
    });
    if (!all.length) { toast('当前时间轴未找到显著局部峰值'); return; }
    let target = all[0];
    if (direction !== 'max') {
      const sorted = [...all].sort((a, b) => a.timeSec - b.timeSec);
      const center = (viewRange.start + viewRange.end) / 2 || (selection ? (selection.start + selection.end) / 2 : 0);
      if (direction === 'next') target = sorted.find((p) => p.timeSec > center + 0.01) || sorted[0];
      else {
        const rev = [...sorted].reverse();
        target = rev.find((p) => p.timeSec < center - 0.01) || sorted[sorted.length - 1];
      }
    }
    locatePeak({ ...target, endSec: target.endSec > target.timeSec ? target.endSec : target.timeSec + bucketSec });
    const focusWin = Math.min(summary.durationSec, Math.max(12, 24));
    const mid = target.timeSec + bucketSec / 2;
    chartRef.current?.setZoomSeconds(Math.max(0, mid - focusWin / 2), Math.min(summary.durationSec, mid + focusWin / 2));
    toast(`定位峰值 ${target.value.toFixed(2)} Mbps @ ${target.timeSec.toFixed(2)}s`);
  }, [sessionJobId, summary, bucketSec, selectedVideoIndex, selectedAudioIndex, statMetric, viewRange, selection, locatePeak]);

  const handleVisibleRange = useCallback((r: { start: number; end: number }) => {
    if (viewThrottleRef.current !== null) return;
    viewThrottleRef.current = window.setTimeout(() => {
      viewThrottleRef.current = null;
      setViewRange(r);
    }, 80);
  }, []);

  const startFrameScanAction = useCallback(async (videoIdx?: number) => {
    if (!sessionJobId) { toast('请先导入并完成一个视频的数据包分析'); return; }
    const fjid = uuid();
    frameJobRef.current = fjid;
    setFrameStatus('running');
    setFrameError(null);
    setFrameProgress(null);
    try {
      await vaBridge.startFrameScan({ frameJobId: fjid, sessionJobId, videoStreamIndex: videoIdx ?? selectedVideoIndex });
    } catch (e) {
      setFrameStatus('error');
      setFrameError(formatCoreError(e));
    }
  }, [sessionJobId, selectedVideoIndex]);

  const cancelFrameScanAction = useCallback(() => {
    if (frameJobRef.current) void vaBridge.cancelFrameScan(frameJobRef.current);
  }, []);

  const handleProbeBucket = useCallback((b: ViewBucket | null) => {
    setProbeBucket((prev) => (prev === null && b === null) || (prev && b && prev.start === b.start && prev.end === b.end) ? prev : b);
  }, []);

  return {
    ffStatus, refreshFfmpegStatus,
    jobStatus, progress, error,
    summary, sessionJobId, cachedSessions, pendingQueue,
    buckets, effectiveBucketSec, bucketSec, setBucketSec,
    basis, changeBasis,
    selectedVideoIndex, selectedAudioIndex, selectStreamVideo, selectStreamAudio,
    selection, setSelection, intervalStats, statMetric, setStatMetric,
    visible, toggleSeries, setVisible,
    viewRange, setViewRange: handleVisibleRange, probeBucket, setProbeBucket: handleProbeBucket,
    peakMode, setPeakMode, peakItems, curvePeaks,
    frameStatus, frameProgress, frameResult, frameError, startFrameScanAction, cancelFrameScanAction,
    openFiles, reloadCurrent, cancelCurrent, switchCachedSession,
    locatePeak, jumpPeak, chartRef,
  };
}

export type AnalysisController = ReturnType<typeof useAnalysisSession>;
