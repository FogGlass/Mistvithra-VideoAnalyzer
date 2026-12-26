import React, { useEffect, useState } from 'react';
import { BitrateChart } from '../../components/chart/BitrateChart';
import type { AnalysisController } from './useAnalysisSession';
import { formatBytesParts, formatClock } from './chartMath';
import { vaBridge } from '../../api/bridge';
import { useTheme } from '../../theme/ThemeContext';

export function BitrateWorkspace({ ctrl, onOpenFiles, onOpenExport }: { ctrl: AnalysisController; onOpenFiles: () => void; onOpenExport: () => void }) {
  const { summary, sessionJobId, selection, intervalStats } = ctrl;
  const { resolvedTheme, fontStacks, settings } = useTheme();
  const [fullStats, setFullStats] = useState<{ videoAvg: number; audioKbps: number } | null>(null);

  useEffect(() => {
    if (!sessionJobId || !summary) { setFullStats(null); return; }
    let cancelled = false;
    void vaBridge.getIntervalStats({
      jobId: sessionJobId, startSec: 0, endSec: summary.durationSec, bucketSec: ctrl.bucketSec,
      videoStreamIndex: ctrl.selectedVideoIndex, audioStreamIndex: ctrl.selectedAudioIndex,
    }).then((st) => {
      if (!cancelled) setFullStats({ videoAvg: st.videoAvgMbps, audioKbps: st.audioAvgKbps });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [sessionJobId, summary, ctrl.bucketSec, ctrl.selectedVideoIndex, ctrl.selectedAudioIndex]);

  if (!summary || !sessionJobId) {
    return (
      <div className="center-loading-state">
        {ctrl.jobStatus === 'running' ? (
          <>
            <div className="empty-icon-wrap">分析中</div>
            <h2 className="empty-title">正在解析真实数据包</h2>
            <p className="empty-desc">{ctrl.progress?.message || '正在调用独立 FFprobe 读取元数据…'}</p>
            <div className={`va-progress center-progress`}>
              <div className="va-progress__bar" style={{ width: `${ctrl.progress?.estimatedPercent ?? 8}%` }} />
            </div>
            <button className="va-btn va-btn-danger-outline" type="button" onClick={ctrl.cancelCurrent}>取消分析</button>
          </>
        ) : (
          <>
            <div className="empty-icon-wrap"><FolderIcon /></div>
            <h2 className="empty-title">导入视频开始码率分析</h2>
            <p className="empty-desc">支持 MP4、MKV、MOV、WebM、AVI、TS、M4V。码率由 FFprobe 数据包时间戳与字节数实时聚合，不使用假数据。</p>
            {ctrl.error && <div className="error-banner" style={{ marginBottom: 14 }}>{ctrl.error}</div>}
            <div className="empty-actions">
              <button className="va-btn va-btn-primary" type="button" onClick={onOpenFiles}>选择视频文件（Ctrl+O）</button>
            </div>
            {!ctrl.ffStatus.installed && (
              <p className="va-subtle" style={{ marginTop: 16, fontSize: 12 }}>提示：独立 FFmpeg 尚未就绪，首次分析前会引导你在软件内一键下载（无需系统 FFmpeg）。</p>
            )}
          </>
        )}
      </div>
    );
  }

  const isTotal = ctrl.statMetric === 'total';
  const avgVal = intervalStats ? (isTotal ? intervalStats.totalAvgMbps : intervalStats.videoAvgMbps) : null;
  const peakVal = intervalStats ? (isTotal ? intervalStats.peakTotalBucketMbps : intervalStats.peakVideoBucketMbps) : null;
  const byteParts = intervalStats ? formatBytesParts(intervalStats.videoBytes + intervalStats.audioBytes) : { value: '—', unit: '' };
  const vr = ctrl.viewRange;
  const isGlobal = summary.durationSec > 0 && (vr.end - vr.start) >= summary.durationSec * 0.995;
  const selBucketSecLabel = ctrl.effectiveBucketSec;

  return (
    <>
      <div className="file-strip">
        <div className="file-identity">
          <span className="file-name" title={summary.metadata.filePath}>{summary.metadata.fileName}</span>
          <span className="va-badge va-badge--info">真实 FFprobe 数据</span>
        </div>
        <span className="file-meta-item">{summary.metadata.formatName || '容器未标注'}</span>
        <span className="file-meta-item">{summary.metadata.videoStreams[0]?.codecName?.toUpperCase() || '无视频编码'}</span>
        <span className="file-meta-item">{summary.metadata.videoStreams.find((v) => v.index === ctrl.selectedVideoIndex)?.width ?? summary.metadata.videoStreams[0]?.width ?? '—'}×{summary.metadata.videoStreams.find((v) => v.index === ctrl.selectedVideoIndex)?.height ?? summary.metadata.videoStreams[0]?.height ?? '—'}</span>
        <span className="file-meta-item va-mono">{formatClock(summary.metadata.containerDurationSec ?? summary.durationSec, 0)}</span>
        <span className="file-meta-item va-num" title="所选视频流数据包平均码率">视频包均值 {fullStats ? `${fullStats.videoAvg.toFixed(2)} Mbps` : '—'}</span>
        <span className="file-meta-item va-num meta-optional">音频 {fullStats ? `${fullStats.audioKbps.toFixed(0)} kbps` : '—'}</span>
        <span className="file-meta-item va-num file-meta-rate" title="文件字节×8/容器时长，含封装开销">容器均值 {summary.metadata.fileAvgMbpsFromBytes ? `${summary.metadata.fileAvgMbpsFromBytes.toFixed(2)} Mbps` : '—'}</span>
      </div>

      <div className="chart-head">
        <div className="chart-head-left">
          <h1 className="chart-title">码率曲线</h1>
          <span className="chart-subtitle">
            {summary.basis.toUpperCase()} {summary.basis === 'pts' ? '播放时间轴' : '解码时间轴'} · 实际桶宽 {selBucketSecLabel}s · 精确折线
          </span>
          {summary.discontinuities.length > 0 && <span className="va-badge va-badge--caution" title={summary.discontinuities.slice(0, 8).map((d) => `${d.timeSec.toFixed(2)}s: ${d.deltaSec.toFixed(2)}s`).join('\n')}>DTS 跳变 {summary.discontinuities.length} 处</span>}
        </div>
        <div className="chart-head-right">
          <span className="va-mono va-subtle">可视 {formatClock(vr.start, 1)} – {formatClock(vr.end, 1)} · {isGlobal ? '全局视图' : '局部视图'}</span>
          {selection && <span className="sel-pill va-mono">选区 {formatClock(selection.start, 2)} – {formatClock(selection.end, 2)}</span>}
          {selection && <button className="va-btn va-btn-sm va-btn-ghost" type="button" onClick={() => ctrl.setSelection(null)}>清除</button>}
        </div>
      </div>

      <div className="chart-stage-relative">
        <BitrateChart
          ref={ctrl.chartRef}
          sessionKey={sessionJobId}
          buckets={ctrl.buckets}
          durationSec={summary.durationSec}
          basis={summary.basis}
          visible={ctrl.visible}
          selection={ctrl.selection}
          onSelectionChange={ctrl.setSelection}
          visiblePeaks={ctrl.curvePeaks}
          discontinuities={summary.discontinuities}
          theme={resolvedTheme}
          fontUi={fontStacks.ui}
          fontMono={fontStacks.mono}
          showAreaFill={settings.showAreaFill}
          yLogScale={settings.yLogScale}
          bucketLabelSec={ctrl.effectiveBucketSec}
          onVisibleRangeChange={ctrl.setViewRange}
          onProbe={ctrl.setProbeBucket}
          onPeakClick={ctrl.locatePeak}
        />

        {ctrl.jobStatus === 'running' && (
          <div className="job-progress-overlay">
            <div className="job-progress-line">
              <strong>正在后台分析{ctrl.summary ? '新任务（当前仍显示上一完成会话）' : ''}</strong>
              <span className="va-subtle">{ctrl.progress?.message || '准备 FFprobe…'}</span>
              <button className="va-btn va-btn-sm va-btn-danger-outline" type="button" onClick={ctrl.cancelCurrent}>取消</button>
            </div>
            <div className={`va-progress${ctrl.progress?.estimatedPercent == null ? ' is-indeterminate' : ''}`}>
              <div className="va-progress__bar" style={{ width: `${ctrl.progress?.estimatedPercent ?? 15}%` }} />
            </div>
          </div>
        )}

        {ctrl.jobStatus === 'error' && ctrl.error && (
          <div className="error-banner error-overlay-banner">
            <span>分析失败：{ctrl.error}</span>
            <button className="va-btn va-btn-sm" type="button" onClick={ctrl.reloadCurrent}>重试</button>
          </div>
        )}
      </div>

      <div className="stat-strip">
        <button className="stat-cell" type="button" title="总字节 × 8 / 区间时长">
          <div className="stat-label-row"><span>{selection ? '选区' : '全片'}平均码率（{isTotal ? '视音频合计' : '视频包'}）</span></div>
          <div className="stat-value-row"><span className="stat-val va-mono">{avgVal != null ? avgVal.toFixed(2) : '—'}</span><span className="stat-unit">Mbps</span></div>
        </button>
        <button className="stat-cell" type="button" title="点击定位区间最高峰值" onClick={() => void ctrl.jumpPeak('max')}>
          <div className="stat-label-row"><span>{selection ? '选区' : '全片'}峰值码率</span></div>
          <div className="stat-value-row"><span className="stat-val va-mono">{peakVal != null ? peakVal.toFixed(2) : '—'}</span><span className="stat-unit">Mbps</span>{!isTotal && intervalStats && <span className="stat-inline-meta va-mono">@ {formatClock(intervalStats.peakVideoBucketTime, 1)}</span>}</div>
        </button>
        <button className="stat-cell" type="button" title="最低非零视频桶码率（真实断档空桶单独统计）">
          <div className="stat-label-row"><span>最低码率（不含断档）</span></div>
          <div className="stat-value-row"><span className="stat-val va-mono">{intervalStats ? intervalStats.minVideoBucketMbps.toFixed(2) : '—'}</span><span className="stat-unit">Mbps</span></div>
        </button>
        <button className="stat-cell" type="button" onClick={onOpenExport} title="点击导出当前统计区间数据">
          <div className="stat-label-row"><span>数据包总字节</span></div>
          <div className="stat-value-row"><span className="stat-val va-mono">{byteParts.value}</span><span className="stat-unit">{byteParts.unit}</span>{intervalStats && <span className="stat-inline-meta">· {((intervalStats.videoPackets + intervalStats.audioPackets) / 1000).toFixed(1)}k 包</span>}</div>
        </button>
        <button className="stat-cell" type="button" title="区间时长与关键帧数据包数量">
          <div className="stat-label-row"><span>统计区间时长</span></div>
          <div className="stat-value-row"><span className="stat-val va-mono">{intervalStats ? intervalStats.durationSec.toFixed(1) : '—'}</span><span className="stat-unit">s</span>{intervalStats && <span className="stat-inline-meta">· K ×{intervalStats.keyframePackets}</span>}</div>
        </button>
      </div>
    </>
  );
}

function FolderIcon() {
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>;
}
