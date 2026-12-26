import React, { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import { themes } from '@video-analyzer/design-tokens/tokens';
import type { FpsBucket } from '../../types/media';
import type { AnalysisController } from '../analysis/useAnalysisSession';
import { formatBytes, formatClock } from '../analysis/chartMath';
import { useTheme } from '../../theme/ThemeContext';

function FpsChart({ buckets, theme, fontMono }: { buckets: FpsBucket[]; theme: 'dark' | 'light'; fontMono: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<ReturnType<typeof echarts.init> | null>(null);

  useEffect(() => {
    if (!ref.current) return;
    const ch = echarts.init(ref.current);
    chartRef.current = ch;
    const ro = new ResizeObserver(() => ch.resize());
    ro.observe(ref.current);
    return () => { ro.disconnect(); ch.dispose(); };
  }, []);

  useEffect(() => {
    const ch = chartRef.current;
    if (!ch) return;
    const c = themes[theme].color;
    ch.setOption({
      animation: false,
      backgroundColor: c['bg-canvas'],
      grid: { left: 52, right: 20, top: 28, bottom: 34 },
      xAxis: {
        type: 'value', min: 0, max: buckets.length ? buckets[buckets.length - 1].end : 1,
        axisLabel: { color: c['text-tertiary'], fontSize: 11, fontFamily: fontMono, formatter: (v: number) => formatClock(v, 0) },
        axisLine: { lineStyle: { color: c['chart-axis-line'] } }, splitLine: { show: false },
      },
      yAxis: {
        type: 'value', min: 0, scale: true, name: 'FPS',
        nameTextStyle: { color: c['text-tertiary'], fontFamily: fontMono, fontSize: 11 },
        axisLabel: { color: c['text-tertiary'], fontSize: 11, fontFamily: fontMono },
        splitLine: { lineStyle: { color: c['chart-grid'] } },
      },
      tooltip: { trigger: 'axis', backgroundColor: c['bg-panel'], borderColor: c['border-hairline'], textStyle: { color: c['text-primary'], fontSize: 12, fontFamily: fontMono } },
      series: [{
        type: 'line', name: '每秒帧数（FPS）', data: buckets.map((b) => [b.start, b.fps]),
        smooth: false, showSymbol: false, lineStyle: { width: 2, color: c['chart-video'] }, itemStyle: { color: c['chart-video'] },
      }],
    }, { notMerge: true });
  }, [buckets, theme, fontMono]);

  return <div className="fps-chart-host" ref={ref} data-testid="fps-chart-host" />;
}

export function FramePanel({ ctrl }: { ctrl: AnalysisController }) {
  const { resolvedTheme, fontStacks } = useTheme();
  const { summary, frameStatus, frameResult, frameProgress, frameError } = ctrl;

  if (!summary) {
    return (
      <div className="feature-empty">
        <h2>帧分析（FPS / I·P·B / GOP）</h2>
        <p className="va-muted">请先导入并完成一个视频文件的包级分析，再运行帧级扫描。</p>
      </div>
    );
  }

  return (
    <div className="frame-panel va-scroll">
      <div className="file-strip">
        <div className="file-identity">
          <span className="file-name">{summary.metadata.fileName}</span>
          <span className="va-badge va-badge--accent">帧级数据来自 FFprobe -show_frames</span>
        </div>
        <span className="file-meta-item">视频流 V index={ctrl.selectedVideoIndex ?? summary.metadata.defaultVideoIndex}</span>
      </div>

      <div className="frame-action-bar">
        <div className="frame-action-text">
          <strong>{frameStatus === 'done' ? '帧级扫描已完成' : frameStatus === 'running' ? '正在读取逐帧信息…' : '尚未运行帧级扫描'}</strong>
          <p className="va-subtle">
            {frameStatus === 'running' && frameProgress
              ? `${frameProgress.message}${frameProgress.estimatedPercent != null ? ` · 估算进度 ${frameProgress.estimatedPercent.toFixed(1)}%` : ''}`
              : '包级分析只可靠读取关键帧标记 flags=K；I/P/B 帧类型与精确 GOP 必须来自这里的帧扫描（pict_type / key_frame）。'}
          </p>
        </div>
        <div className="frame-action-btns">
          {frameStatus === 'running' ? (
            <button className="va-btn va-btn-danger-outline" type="button" onClick={ctrl.cancelFrameScanAction}>取消帧扫描</button>
          ) : (
            <button className="va-btn va-btn-primary" type="button" onClick={() => void ctrl.startFrameScanAction(ctrl.selectedVideoIndex)}>开始帧扫描</button>
          )}
        </div>
      </div>

      {frameStatus === 'running' && (
        <div className={`va-progress${frameProgress?.estimatedPercent == null ? ' is-indeterminate' : ''}`}>
          <div className="va-progress__bar" style={{ width: `${frameProgress?.estimatedPercent ?? 0}%` }} />
        </div>
      )}
      {frameStatus === 'error' && <div className="error-banner" style={{ margin: '10px 16px' }}>帧扫描失败：{frameError}</div>}

      {frameResult && (
        <>
          <div className="stat-strip frame-stats-band">
            <div className="stat-cell-static"><div className="stat-label-row">总帧数</div><div className="stat-value-row"><span className="stat-val va-mono">{frameResult.frameCount.toLocaleString()}</span></div></div>
            <div className="stat-cell-static"><div className="stat-label-row">平均 FPS</div><div className="stat-value-row"><span className="stat-val va-mono">{frameResult.avgFps ? frameResult.avgFps.toFixed(2) : '—'}</span></div></div>
            <div className="stat-cell-static"><div className="stat-label-row">GOP 数量</div><div className="stat-value-row"><span className="stat-val va-mono">{frameResult.gops.length}</span></div></div>
            <div className="stat-cell-static"><div className="stat-label-row">平均 GOP 间隔</div><div className="stat-value-row"><span className="stat-val va-mono">{frameResult.avgGopSec ? `${frameResult.avgGopSec.toFixed(3)}` : '—'}</span><span className="stat-unit">s</span></div></div>
            <div className="stat-cell-static"><div className="stat-label-row">GOP 极值 (min–max)</div><div className="stat-value-row"><span className="stat-val va-mono" style={{ fontSize: 16 }}>{frameResult.minGopSec != null && frameResult.maxGopSec != null ? `${frameResult.minGopSec.toFixed(2)}–${frameResult.maxGopSec.toFixed(2)}` : '—'}</span></div></div>
          </div>

          <div className="frame-section-title">FPS 曲线（每秒帧数桶，精确反映 VFR 波动）</div>
          <FpsChart buckets={frameResult.fpsBuckets} theme={resolvedTheme} fontMono={fontStacks.mono} />

          <div className="frame-grid-2">
            <div>
              <div className="frame-section-title">帧类型分布（pict_type）</div>
              <table className="va-table">
                <thead><tr><th>类型</th><th className="num">帧数</th><th className="num">占比</th><th className="num">平均大小</th></tr></thead>
                <tbody>
                  {frameResult.typeStats.map((t) => (
                    <tr key={t.frameType}>
                      <td><span className={`va-badge ${t.frameType === 'I' ? 'va-badge--accent' : t.frameType === 'B' ? 'va-badge--info' : ''}`}>{t.frameType}</span></td>
                      <td className="num va-mono">{t.count.toLocaleString()}</td>
                      <td className="num va-mono">{frameResult.frameCount > 0 ? `${((t.count / frameResult.frameCount) * 100).toFixed(1)}%` : '—'}</td>
                      <td className="num va-mono">{formatBytes(t.avgBytes)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div>
              <div className="frame-section-title">GOP 列表（点击跳转到码率曲线对应时间）</div>
              <div className="gop-table-wrap va-scroll">
                <table className="va-table">
                  <thead><tr><th>#</th><th>关键帧时间</th><th className="num">时长</th><th className="num">帧数</th></tr></thead>
                  <tbody>
                    {frameResult.gops.slice(0, 500).map((g) => (
                      <tr key={g.index} style={{ cursor: 'pointer' }} onClick={() => {
                        // Switch back to bitrate chart and select a small context window.
                        const start = Math.max(0, g.keyframeTimeSec - 0.5);
                        ctrl.setSelection({ start, end: Math.min(summary.durationSec, g.endSec) });
                        window.dispatchEvent(new CustomEvent('va-switch-nav', { detail: 'bitrate' }));
                        setTimeout(() => ctrl.chartRef.current?.setZoomSeconds(Math.max(0, g.keyframeTimeSec - 3), Math.min(summary.durationSec, g.keyframeTimeSec + 3)), 30);
                      }}>
                        <td className="va-mono">{g.index}</td>
                        <td className="va-mono">{formatClock(g.keyframeTimeSec, 3)}</td>
                        <td className="num va-mono">{g.durationSec.toFixed(3)}s</td>
                        <td className="num va-mono">{g.frameCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
