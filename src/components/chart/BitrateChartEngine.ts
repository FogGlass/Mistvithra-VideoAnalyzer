import * as echarts from 'echarts';
import { themes } from '@video-analyzer/design-tokens/tokens';
import type { Discontinuity, PeakItem, TimeBasis, ViewBucket } from '../../types/media';
import { computeGapRuns, formatAxisMbps, formatBytes, formatClock, niceTimeStep, snapRangeToBuckets } from '../../features/analysis/chartMath';

type EChartsInstance = ReturnType<typeof echarts.init>;
type PaletteTheme = (typeof themes)['dark'];

export interface ChartEngineProps {
  buckets: ViewBucket[];
  durationSec: number;
  basis: TimeBasis;
  visible: { video: boolean; audio: boolean; total: boolean };
  selection: { start: number; end: number } | null;
  visiblePeaks: PeakItem[];
  discontinuities: Discontinuity[];
  theme: 'dark' | 'light';
  fontUi: string;
  fontMono: string;
  showAreaFill: boolean;
  yLogScale: boolean;
  bucketLabelSec: number;
}

export interface ChartEngineCallbacks {
  onSelectionChange: (sel: { start: number; end: number } | null) => void;
  onVisibleRangeChange: (range: { start: number; end: number }) => void;
  onProbe: (bucket: ViewBucket | null) => void;
  onPeakClick: (peak: PeakItem) => void;
}

interface BrushDrag {
  mode: 'brush' | 'pan';
  startX: number;
  lastX: number;
  moved: boolean;
  rawStart: number;
  rawEnd: number;
}

function makeHatchCanvas(strokeColor: string): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 8;
  c.height = 8;
  const ctx = c.getContext('2d')!;
  ctx.strokeStyle = strokeColor;
  ctx.globalAlpha = 0.42;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(-2, 10); ctx.lineTo(10, -2);
  ctx.moveTo(-2, 2); ctx.lineTo(2, -2);
  ctx.moveTo(6, 10); ctx.lineTo(10, 6);
  ctx.stroke();
  return c;
}

function escapeHtml(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export class BitrateChartEngine {
  private el: HTMLElement;
  private chart: EChartsInstance;
  private props: ChartEngineProps;
  private cb: ChartEngineCallbacks;
  private hatch: Record<string, unknown>;
  private series: Record<string, any>[] = [];
  private drag: BrushDrag | null = null;
  private spacePressed = false;
  private ro: ResizeObserver;
  private raf = 0;
  private zoomRaf = 0;

  constructor(el: HTMLElement, props: ChartEngineProps, cb: ChartEngineCallbacks) {
    this.el = el;
    this.props = props;
    this.cb = cb;
    this.chart = echarts.init(el, undefined, { renderer: 'canvas' });
    this.hatch = { image: makeHatchCanvas(themes[props.theme].color['chart-gap-border']), repeat: 'repeat' };
    this.bindEvents();
    this.ro = new ResizeObserver(() => {
      cancelAnimationFrame(this.raf);
      this.raf = requestAnimationFrame(() => {
        this.chart.resize();
        this.applyLayout();
        this.applySeries();
      });
    });
    this.ro.observe(el);
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    cancelAnimationFrame(this.zoomRaf);
    this.ro.disconnect();
    this.chart.dispose();
  }

  setSpacePressed(v: boolean): void { this.spacePressed = v; }
  setSpaceCursor(active: boolean): void {
    this.spacePressed = active;
    this.el.style.cursor = active ? 'grab' : '';
  }

  private gridGeometry() {
    const h = this.el.clientHeight || 480;
    const audioOn = this.props.visible.audio;
    const mainBottom = audioOn ? 114 : 58;
    return { h, mainBottom, mainPlotBottom: h - mainBottom, audioTop: h - 104, audioHeight: 50 };
  }

  private getZoomPct(): { start: number; end: number } {
    const opt: any = this.chart.getOption();
    const z = opt?.dataZoom?.[0];
    if (z && Number.isFinite(z.start) && Number.isFinite(z.end)) return { start: z.start, end: z.end };
    return { start: 0, end: 100 };
  }

  getVisibleTimes(): { start: number; end: number } {
    const pct = this.getZoomPct();
    return { start: (pct.start / 100) * this.props.durationSec, end: (pct.end / 100) * this.props.durationSec };
  }

  setZoomSeconds(start: number, end: number): void {
    const dur = Math.max(0.01, this.props.durationSec);
    const s = Math.max(0, Math.min(dur, start));
    const e = Math.max(s + Math.min(0.2, dur), Math.min(dur, end));
    this.chart.dispatchAction({ type: 'dataZoom', start: (s / dur) * 100, end: (e / dur) * 100 });
  }

  resetZoom(): void { this.chart.dispatchAction({ type: 'dataZoom', start: 0, end: 100 }); }

  zoomBy(factor: number): void {
    const pct = this.getZoomPct();
    const span = pct.end - pct.start;
    const ns = Math.max((0.2 / Math.max(1, this.props.durationSec)) * 100, Math.min(100, span * factor));
    const mid = pct.start + span / 2;
    let start = mid - ns / 2;
    start = Math.max(0, Math.min(100 - ns, start));
    this.chart.dispatchAction({ type: 'dataZoom', start, end: start + ns });
  }

  panSeconds(deltaSec: number): void {
    const pct = this.getZoomPct();
    const span = pct.end - pct.start;
    const deltaPct = (deltaSec / Math.max(1, this.props.durationSec)) * 100;
    const ns = Math.max(0, Math.min(100 - span, pct.start + deltaPct));
    this.chart.dispatchAction({ type: 'dataZoom', start: ns, end: ns + span });
  }

  update(next: ChartEngineProps, nextCb: ChartEngineCallbacks): void {
    const prevTheme = this.props.theme;
    const prevVisAudio = this.props.visible.audio;
    this.props = next;
    this.cb = nextCb;
    if (prevTheme !== next.theme) {
      this.hatch = { image: makeHatchCanvas(themes[next.theme].color['chart-gap-border']), repeat: 'repeat' };
    }
    this.chart.setOption(this.buildOption(), { notMerge: true });
    if (prevVisAudio !== next.visible.audio) this.applyLayout();
    this.applySeries();
    this.emitVisibleRange();
  }

  setSelection(sel: { start: number; end: number } | null): void {
    this.props = { ...this.props, selection: sel };
    this.applySeries();
  }

  showTipAtBucket(index: number): void {
    const b = this.props.buckets[index];
    if (!b) return;
    this.chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: index });
  }

  focusWindowForProbe(b: ViewBucket): void {
    const vs = this.getVisibleTimes();
    if (b.start < vs.start || b.start > vs.end) {
      this.setZoomSeconds(Math.max(0, b.start - 8), Math.min(this.props.durationSec, b.end + 8));
    }
  }

  private niceTicks(): number {
    const vs = this.getVisibleTimes();
    return niceTimeStep(Math.max(0.05, vs.end - vs.start));
  }

  private formatTimeLabel(val: number): string {
    const span = this.getVisibleTimes().end - this.getVisibleTimes().start;
    if (span <= 2) return formatClock(val, 2);
    return span < 60 ? formatClock(val, 1) : formatClock(val, 0);
  }

  private buildGridAndAxes(): { grid: any[]; xAxis: any[]; yAxis: any[] } {
    const theme = themes[this.props.theme].color;
    const p = this.props;
    const g = this.gridGeometry();
    const audioOn = p.visible.audio;
    const tick = this.niceTicks();
    const audioVals = p.buckets.map((b) => b.audioKbps);
    const rawMaxAudio = Math.max(64, ...audioVals) * 1.2;
    const audioMax = Math.ceil(rawMaxAudio / 50) * 50;

    return {
      grid: [
        { left: 64, right: 26, top: 34, bottom: g.mainBottom, containLabel: false },
        { left: 64, right: 26, top: g.audioTop, height: audioOn ? g.audioHeight : 1, containLabel: false },
      ],
      xAxis: [
        {
          type: 'value', gridIndex: 0, min: 0, max: p.durationSec, interval: tick,
          axisLine: { show: !audioOn, lineStyle: { color: theme['chart-axis-line'] } },
          axisTick: { show: false },
          axisLabel: {
            show: !audioOn, color: theme['text-tertiary'], fontSize: 11, fontFamily: p.fontMono, margin: 8,
            formatter: (val: number) => this.formatTimeLabel(val),
          },
          splitLine: { show: false },
        },
        {
          type: 'value', gridIndex: 1, min: 0, max: p.durationSec, interval: tick,
          axisLine: { show: true, lineStyle: { color: theme['chart-axis-line'] } },
          axisTick: { show: audioOn, lineStyle: { color: theme['chart-axis-line'] } },
          axisLabel: {
            show: audioOn, color: theme['text-tertiary'], fontSize: 11, fontFamily: p.fontMono, margin: 7,
            formatter: (val: number) => this.formatTimeLabel(val),
          },
          splitLine: { show: false },
        },
      ],
      yAxis: [
        {
          type: p.yLogScale ? 'log' : 'value', gridIndex: 0, min: p.yLogScale ? 0.05 : 0, scale: true, name: '',
          axisLine: { show: false }, axisTick: { show: false },
          axisLabel: {
            color: theme['text-tertiary'], fontSize: 11, fontFamily: p.fontMono, margin: 10,
            formatter: (val: number) => formatAxisMbps(val),
          },
          splitLine: { show: true, lineStyle: { color: theme['chart-grid'], width: 1 } },
        },
        {
          type: 'value', gridIndex: 1, min: 0, max: audioMax, interval: audioMax, splitNumber: 1, name: '',
          axisLine: { show: false }, axisTick: { show: false },
          axisLabel: { show: audioOn, color: theme['text-tertiary'], fontSize: 11, fontFamily: p.fontMono, margin: 10, formatter: (v: number) => String(Math.round(v)) },
          splitLine: { show: audioOn, lineStyle: { color: theme['chart-grid'], width: 1 } },
        },
      ],
    };
  }

  private applyLayout(): void {
    const layout = this.buildGridAndAxes();
    this.chart.setOption({ grid: layout.grid, xAxis: layout.xAxis, yAxis: layout.yAxis });
  }

  private buildSeries(): Record<string, any>[] {
    const t = themes[this.props.theme].color;
    const p = this.props;
    const videoData = p.visible.video ? p.buckets.map((b) => ({ value: [b.start, p.yLogScale && b.videoBytes === 0 ? null : +b.videoMbps.toFixed(5)], meta: b })) : [];
    const totalData = p.visible.total ? p.buckets.map((b) => ({ value: [b.start, +b.totalMbps.toFixed(5)], meta: b })) : [];
    const audioData = p.visible.audio ? p.buckets.map((b) => ({ value: [b.start, +b.audioKbps.toFixed(3)], meta: b })) : [];

    const sel = p.selection;
    const gapRuns = computeGapRuns(p.buckets).slice(0, 500);

    return [
      {
        id: 's-video', name: '视频码率', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: videoData,
        showSymbol: false, symbol: 'circle', symbolSize: 5, smooth: false, connectNulls: false,
        lineStyle: { width: 2, color: t['chart-video'], type: 'solid' }, itemStyle: { color: t['chart-video'] },
        areaStyle: p.showAreaFill ? { color: t['chart-video-fill'] } : undefined,
        emphasis: { focus: 'none' }, z: 5,
      },
      {
        id: 's-audio', name: '音频码率', type: 'line', xAxisIndex: 1, yAxisIndex: 1, data: audioData,
        showSymbol: false, symbol: 'circle', symbolSize: 4, smooth: false, connectNulls: false,
        lineStyle: { width: 1.75, color: t['chart-audio'], type: [4, 3] }, itemStyle: { color: t['chart-audio'] },
        areaStyle: p.showAreaFill ? { color: t['chart-audio-fill'] } : undefined,
        emphasis: { focus: 'none' }, z: 3,
      },
      {
        id: 's-total', name: '合计码率', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: totalData,
        showSymbol: false, symbol: 'circle', symbolSize: 5, smooth: false, connectNulls: false,
        lineStyle: { width: 1.75, color: t['chart-total'], type: [3, 3] }, itemStyle: { color: t['chart-total'] },
        emphasis: { focus: 'none' }, z: 4,
      },
      {
        id: 's-selection', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: [], silent: true,
        markArea: {
          silent: true, itemStyle: { color: t['chart-selection-fill'] },
          label: {
            show: !!sel, position: 'insideTop', distance: 6, color: t['accent-text'], fontSize: 11, fontFamily: p.fontUi,
            formatter: sel ? `${formatClock(sel.start, 1)} – ${formatClock(sel.end, 1)}（${(sel.end - sel.start).toFixed(1)} s）` : '',
          },
          data: sel ? [[{ xAxis: sel.start }, { xAxis: sel.end }]] : [],
        },
        markLine: {
          silent: true, symbol: 'none', label: { show: false }, lineStyle: { color: t['chart-selection-border'], width: 1.2 },
          data: sel ? [{ xAxis: sel.start }, { xAxis: sel.end }] : [],
        },
        z: 6,
      },
      {
        id: 's-gaps', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: [], silent: true,
        markArea: {
          silent: true, itemStyle: { color: this.hatch },
          label: { show: false },
          data: gapRuns.map((r) => [{ xAxis: r.start }, { xAxis: r.end }]),
        },
        markLine: {
          silent: true, symbol: 'none',
          label: { show: false },
          lineStyle: { color: t['text-tertiary'], width: 1, type: 'dotted', opacity: 0.7 },
          data: p.discontinuities.slice(0, 80).map((d) => ({ xAxis: d.timeSec })),
        },
        z: 1,
      },
      {
        id: 's-peaks', type: 'scatter', xAxisIndex: 0, yAxisIndex: 0, data: [], symbol: 'diamond', symbolSize: 8, z: 9,
        itemStyle: { color: t['chart-peak'], borderColor: t['bg-canvas'], borderWidth: 1.5 },
        label: {
          show: true, position: 'top', distance: 7, color: t['text-secondary'], backgroundColor: t['bg-canvas'],
          padding: [1, 3], borderRadius: 2, fontSize: 11, fontFamily: p.fontMono,
          formatter: (item: any) => formatAxisMbps(Number(item.value[1])),
        },
      },
    ];
  }

  private applySeries(): void {
    this.series = this.buildSeries();
    const t = themes[this.props.theme].color;
    this.series[5].data = this.props.visiblePeaks.slice(0, 4).map((pk) => ({ value: [pk.timeSec, pk.value] }));
    this.chart.setOption({
      backgroundColor: t['bg-canvas'],
      series: this.series,
    });
  }

  private buildOption(): Record<string, any> {
    const t = themes[this.props.theme].color;
    const layout = this.buildGridAndAxes();
    const zoom = this.getZoomPct();
    this.series = this.buildSeries();
    this.series[5].data = this.props.visiblePeaks.slice(0, 4).map((pk) => ({ value: [pk.timeSec, pk.value] }));
    return {
      animation: false,
      backgroundColor: t['bg-canvas'],
      textStyle: { fontFamily: this.props.fontUi, color: t['text-primary'] },
      axisPointer: { link: [{ xAxisIndex: 'all' }], lineStyle: { color: t['chart-cursor'], width: 1, type: 'dashed' }, label: { show: false } },
      grid: layout.grid, xAxis: layout.xAxis, yAxis: layout.yAxis,
      dataZoom: [
        {
          type: 'inside', xAxisIndex: [0, 1], filterMode: 'none', start: zoom.start, end: zoom.end,
          zoomOnMouseWheel: true, moveOnMouseMove: false, moveOnMouseWheel: false, minValueSpan: 0.1,
        },
        {
          type: 'slider', xAxisIndex: [0, 1], filterMode: 'none', start: zoom.start, end: zoom.end,
          left: 64, right: 26, bottom: 10, height: 18,
          borderColor: t['chart-axis-line'], backgroundColor: t['bg-well'], fillerColor: t['chart-selection-fill'],
          brushSelect: false, showDetail: false, realtime: true, handleSize: '100%',
          handleStyle: { color: t['chart-selection-border'], borderColor: t['chart-selection-border'] },
          dataBackground: { lineStyle: { color: t['chart-gap-border'], width: 1, opacity: 0.8 }, areaStyle: { color: t['chart-gap'], opacity: 1 } },
          selectedDataBackground: { lineStyle: { color: t['chart-selection-border'], width: 1 }, areaStyle: { color: t['chart-selection-fill'] } },
        },
      ],
      tooltip: {
        trigger: 'axis', confine: true, show: true, transitionDuration: 0,
        backgroundColor: 'transparent', borderWidth: 0, padding: 0, extraCssText: 'box-shadow:none;background:transparent;',
        axisPointer: { type: 'line', lineStyle: { color: t['chart-cursor'], width: 1, type: 'dashed' } },
        formatter: (params: any) => this.formatTooltip(params),
      },
      series: this.series,
    };
  }

  private formatTooltip(params: any): string {
    const rows = Array.isArray(params) ? params.filter((p: any) => p && p.data && p.data.meta) : [];
    if (!rows.length) return '';
    const meta: ViewBucket = rows[0].data.meta;
    const t = themes[this.props.theme].color;
    const present = (id: string) => rows.some((r: any) => r.seriesId === id);
    const line = (label: string, color: string, dashed: boolean, val: string) =>
      `<div class="tt-kv"><span class="tt-k"><i class="tt-swatch" style="border-top:2px ${dashed ? 'dashed' : 'solid'} ${color}"></i>${escapeHtml(label)}</span><span class="tt-v">${escapeHtml(val)}</span></div>`;

    const parts: string[] = [];
    if (present('s-video')) parts.push(line('视频码率', t['chart-video'], false, `${meta.videoMbps.toFixed(3)} Mbps`));
    if (present('s-audio')) parts.push(line('音频码率', t['chart-audio'], true, `${meta.audioKbps.toFixed(1)} kbps`));
    if (present('s-total')) parts.push(line('合计码率', t['chart-total'], true, `${meta.totalMbps.toFixed(3)} Mbps`));

    const kf = meta.keyframePackets > 0
      ? `<span style="color:${t['accent-text']}">关键帧包 K ×${meta.keyframePackets}（flags）</span>`
      : `<span>非 K 包（P/B 需帧扫描确认）</span>`;

    return `<div class="tt-box">
      <div class="tt-head"><span>${formatClock(meta.start, 3)} – ${formatClock(meta.end, 3)}</span><span class="tt-tag">${this.props.bucketLabelSec}s 桶</span></div>
      ${parts.join('')}
      <div class="tt-div"></div>
      <div class="tt-meta">视频包 ${formatBytes(meta.videoBytes)} · ${meta.videoPackets} 包</div>
      <div class="tt-meta">音频包 ${formatBytes(meta.audioBytes)} · ${meta.audioPackets} 包</div>
      <div class="tt-meta">${kf}</div>
      ${meta.videoBytes === 0 ? '<div class="tt-meta tt-warn">本桶无视频数据包（真实空桶/断档）</div>' : ''}
      <div class="tt-foot">${this.props.basis.toUpperCase()} 时间基准 · 桶均值非瞬时单帧</div>
    </div>`;
  }

  private emitVisibleRange(): void {
    const vs = this.getVisibleTimes();
    this.cb.onVisibleRangeChange(vs);
  }

  private isInMainPlot(clientX: number, clientY: number): boolean {
    const rect = this.el.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const g = this.gridGeometry();
    return x >= 64 && x <= this.el.clientWidth - 26 && y >= 34 && y <= g.mainPlotBottom;
  }

  private pixelToTime(clientX: number): number {
    const rect = this.el.getBoundingClientRect();
    const x = clientX - rect.left;
    const val: any = this.chart.convertFromPixel({ gridIndex: 0 }, [x, 100]);
    const t = Array.isArray(val) ? val[0] : val;
    return Math.max(0, Math.min(this.props.durationSec, Number(t) || 0));
  }

  private bindEvents(): void {
    this.chart.on('datazoom', () => {
      cancelAnimationFrame(this.zoomRaf);
      this.zoomRaf = requestAnimationFrame(() => {
        const step = this.niceTicks();
        this.chart.setOption({ xAxis: [{ interval: step }, { interval: step }] });
        this.emitVisibleRange();
      });
    });

    this.chart.on('updateAxisPointer', (event: any) => {
      if (this.drag || this.props.buckets.length === 0) return;
      // Find bucket whose start is nearest to hovered axis value for multi-grid precision.
      const ax = event.axesInfo?.[0];
      const val = ax ? Number(ax.value) : NaN;
      if (!Number.isFinite(val)) return;
      let best: ViewBucket | null = null;
      for (const b of this.props.buckets) {
        if (val >= b.start - 1e-6 && val < b.end - 1e-6) { best = b; break; }
      }
      if (!best) {
        best = this.props.buckets.reduce((prev, cur) => Math.abs(cur.start - val) < Math.abs(prev.start - val) ? cur : prev);
      }
      this.cb.onProbe(best);
    });

    this.el.addEventListener('mouseleave', () => { if (!this.drag) this.cb.onProbe(null); });

    this.el.addEventListener('wheel', (e: WheelEvent) => {
      if (!e.shiftKey || !this.isInMainPlot(e.clientX, e.clientY)) return;
      e.preventDefault();
      e.stopPropagation();
      const span = this.getVisibleTimes().end - this.getVisibleTimes().start;
      this.panSeconds(Math.sign(e.deltaY) * span * 0.12);
    }, { capture: true, passive: false });

    this.el.addEventListener('pointerdown', (e: PointerEvent) => {
      if (!this.isInMainPlot(e.clientX, e.clientY)) return;
      const isPan = e.button === 1 || (e.button === 0 && this.spacePressed);
      const isBrush = e.button === 0 && !this.spacePressed;
      if (!isPan && !isBrush) return;
      e.preventDefault();
      e.stopPropagation();
      this.drag = { mode: isPan ? 'pan' : 'brush', startX: e.clientX, lastX: e.clientX, moved: false, rawStart: this.pixelToTime(e.clientX), rawEnd: this.pixelToTime(e.clientX) };
      this.chart.dispatchAction({ type: 'hideTip' });
      try { this.el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    }, { capture: true });

    this.el.addEventListener('pointermove', (e: PointerEvent) => {
      if (!this.drag) return;
      const d = this.drag;
      if (Math.abs(e.clientX - d.startX) > 3) d.moved = true;
      if (d.mode === 'brush') {
        d.rawEnd = this.pixelToTime(e.clientX);
        const snap = snapRangeToBuckets(this.props.buckets, Math.min(d.rawStart, d.rawEnd), Math.max(d.rawStart, d.rawEnd), this.props.durationSec);
        const prev = this.props.selection;
        if (!prev || Math.abs(prev.start - snap.start) > 1e-6 || Math.abs(prev.end - snap.end) > 1e-6) {
          this.setSelection(snap);
          this.cb.onSelectionChange(snap);
        }
      } else {
        const dx = this.pixelToTime(d.lastX) - this.pixelToTime(e.clientX);
        d.lastX = e.clientX;
        if (d.moved) this.panSeconds(dx);
      }
    }, { capture: true });

    const finish = (e: PointerEvent) => {
      if (!this.drag) return;
      const d = this.drag;
      this.drag = null;
      try { this.el.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      if (d.mode === 'brush') {
        if (!d.moved || Math.abs(d.rawEnd - d.rawStart) < 1e-4) {
          this.setSelection(null);
          this.cb.onSelectionChange(null);
        } else {
          const snap = snapRangeToBuckets(this.props.buckets, Math.min(d.rawStart, d.rawEnd), Math.max(d.rawStart, d.rawEnd), this.props.durationSec);
          this.setSelection(snap);
          this.cb.onSelectionChange(snap);
        }
      }
    };
    this.el.addEventListener('pointerup', finish, { capture: true });
    this.el.addEventListener('pointercancel', finish, { capture: true });
    this.el.addEventListener('dblclick', () => this.resetZoom());

    this.chart.on('click', (params: any) => {
      if (params.seriesId === 's-peaks' && params.dataIndex >= 0) {
        const pk = this.props.visiblePeaks[params.dataIndex];
        if (pk) this.cb.onPeakClick(pk);
      }
    });
  }
}
