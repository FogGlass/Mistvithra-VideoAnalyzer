/*
 * Apache ECharts adapter for the Stage-2 interactive visual preview.
 * Separated from demo-data.js and page wiring (workbench.js).
 * Receives concrete hex/rgba token values (never CSS var() strings) for Canvas drawing.
 */
(function (root) {
  'use strict';

  const D = root.VADemoData;

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function px(value, fallback) {
    const n = parseFloat(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function roundNiceMax(value) {
    if (value <= 64) return 64;
    if (value <= 160) return 192;
    if (value <= 256) return 256;
    return Math.ceil(value / 128) * 128;
  }

  function makeHatchCanvas(strokeColor) {
    const c = document.createElement('canvas');
    c.width = 8;
    c.height = 8;
    const ctx = c.getContext('2d');
    ctx.strokeStyle = strokeColor;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(-2, 10);
    ctx.lineTo(10, -2);
    ctx.moveTo(-2, 2);
    ctx.lineTo(2, -2);
    ctx.moveTo(6, 10);
    ctx.lineTo(10, 6);
    ctx.stroke();
    return c;
  }

  class BitrateChart {
    constructor(el, options) {
      this.el = el;
      this.opts = options || {};
      this.chart = echarts.init(el, null, { renderer: 'canvas' });
      this.themeName = 'dark';
      this.duration = D.DURATION_SEC;
      this.buckets = [];
      this.bucketSec = 1;
      this.basis = 'pts';
      this.statMetric = 'video';
      this.visible = { video: true, audio: true, total: false };
      this.selection = null;
      this.showFill = false;
      this.logScale = false;
      this.showKeyframes = false;
      this.showPeaks = true;
      this.spacePressed = false;
      this.drag = null;
      this.hatchPattern = null;
      this.seriesConfigs = [];

      this.bindEvents();
      this.resizeObserver = new ResizeObserver(() => {
        cancelAnimationFrame(this.resizeRaf);
        this.resizeRaf = requestAnimationFrame(() => {
          this.chart.resize();
          this.applyLayout();
          this.refreshPeaks();
        });
      });
      this.resizeObserver.observe(el);
    }

    setTokens(themeName) {
      const bundle = root.VA_DESIGN_TOKENS;
      this.themeName = themeName;
      this.palette = {
        t: bundle.themes[themeName],
        c: bundle.components[themeName].chart,
        shared: bundle.shared,
      };
      this.hatchPattern = { image: makeHatchCanvas(this.palette.t.color['chart-gap-border']), repeat: 'repeat' };
      this.chart.setOption({ backgroundColor: this.palette.t.color['bg-canvas'] });
    }

    setData(buckets, duration, bucketSec, basis) {
      this.buckets = buckets;
      this.duration = duration;
      this.bucketSec = bucketSec;
      this.basis = basis;
      this.selection = null;
    }

    setVisible(map) {
      Object.assign(this.visible, map);
    }

    setStatMetric(metric) {
      this.statMetric = metric;
    }

    getZoomPct() {
      const z = this.chart.getOption()?.dataZoom?.[0];
      if (z && Number.isFinite(z.start) && Number.isFinite(z.end)) return { start: z.start, end: z.end };
      return { start: 0, end: 100 };
    }

    getVisibleTimes() {
      const pct = this.getZoomPct();
      return { start: (pct.start / 100) * this.duration, end: (pct.end / 100) * this.duration };
    }

    setZoomSeconds(start, end) {
      const s = Math.max(0, Math.min(this.duration, start));
      const e = Math.max(s + Math.min(0.5, this.duration), Math.min(this.duration, end));
      this.chart.dispatchAction({ type: 'dataZoom', start: (s / this.duration) * 100, end: (e / this.duration) * 100 });
    }

    resetZoom() {
      this.chart.dispatchAction({ type: 'dataZoom', start: 0, end: 100 });
    }

    zoomFactor(factor, centerTime) {
      const pct = this.getZoomPct();
      const spanPct = pct.end - pct.start;
      const newSpan = Math.max(0.2 / this.duration * 100, Math.min(100, spanPct * factor));
      const centerPct = centerTime !== undefined ? (centerTime / this.duration) * 100 : pct.start + spanPct / 2;
      const ratio = spanPct > 0 ? (centerPct - pct.start) / spanPct : 0.5;
      let ns = centerPct - newSpan * ratio;
      ns = Math.max(0, Math.min(100 - newSpan, ns));
      this.chart.dispatchAction({ type: 'dataZoom', start: ns, end: ns + newSpan });
    }

    panSeconds(deltaSec) {
      const pct = this.getZoomPct();
      const spanPct = pct.end - pct.start;
      const deltaPct = (deltaSec / this.duration) * 100;
      let ns = pct.start + deltaPct;
      ns = Math.max(0, Math.min(100 - spanPct, ns));
      this.chart.dispatchAction({ type: 'dataZoom', start: ns, end: ns + spanPct });
    }

    gridGeometry() {
      const h = this.el.clientHeight || 480;
      const audioOn = this.visible.audio;
      const mainBottom = audioOn ? 114 : 58;
      const mainPlotBottom = h - mainBottom;
      const audioTop = h - 104;
      const audioHeight = 50;
      return { h, mainBottom, mainPlotBottom, audioTop, audioHeight };
    }

    buildSeries() {
      const { c, t } = this.palette;
      const videoData = this.visible.video ? this.buckets.map((b) => ({ value: [b.start, this.logScale && b.videoBytes === 0 ? null : +b.videoMbps.toFixed(4)], meta: b })) : [];
      const totalData = this.visible.total ? this.buckets.map((b) => ({ value: [b.start, +b.totalMbps.toFixed(4)], meta: b })) : [];
      const audioData = this.visible.audio ? this.buckets.map((b) => ({ value: [b.start, +b.audioKbps.toFixed(3)], meta: b })) : [];

      const sel = this.selection;
      const selLabel = sel
        ? `${D.formatClock(sel.start, 1)} – ${D.formatClock(sel.end, 1)}（${(sel.end - sel.start).toFixed(1)} s）`
        : '';

      const peakMetric = this.statMetric === 'total' ? 'total' : 'video';
      const peakColor = c.peakColor;

      return [
        {
          id: 's-video',
          name: '视频码率',
          type: 'line',
          xAxisIndex: 0,
          yAxisIndex: 0,
          data: videoData,
          showSymbol: false,
          symbol: 'circle',
          symbolSize: 5,
          smooth: c.smooth,
          connectNulls: c.connectNulls,
          lineStyle: { width: px(c.videoWidth, 2), color: c.videoColor, type: 'solid', cap: 'round' },
          itemStyle: { color: c.videoColor },
          areaStyle: this.showFill ? { color: c.videoFill } : undefined,
          emphasis: { focus: 'none' },
          z: 5,
        },
        {
          id: 's-audio',
          name: '音频码率',
          type: 'line',
          xAxisIndex: 1,
          yAxisIndex: 1,
          data: audioData,
          showSymbol: false,
          symbol: 'circle',
          symbolSize: 4,
          smooth: c.smooth,
          connectNulls: c.connectNulls,
          lineStyle: { width: px(c.audioWidth, 1.75), color: c.audioColor, type: Array.isArray(c.audioDashArray) ? c.audioDashArray : 'dashed' },
          itemStyle: { color: c.audioColor },
          areaStyle: this.showFill ? { color: c.audioFill } : undefined,
          emphasis: { focus: 'none' },
          z: 3,
        },
        {
          id: 's-total',
          name: '合计码率',
          type: 'line',
          xAxisIndex: 0,
          yAxisIndex: 0,
          data: totalData,
          showSymbol: false,
          symbol: 'circle',
          symbolSize: 5,
          smooth: c.smooth,
          connectNulls: c.connectNulls,
          lineStyle: { width: px(c.totalWidth, 1.75), color: c.totalColor, type: Array.isArray(c.totalDashArray) ? c.totalDashArray : [3, 3] },
          itemStyle: { color: c.totalColor },
          emphasis: { focus: 'none' },
          z: 4,
        },
        {
          id: 's-selection',
          type: 'line',
          xAxisIndex: 0,
          yAxisIndex: 0,
          data: [],
          silent: true,
          markArea: {
            silent: true,
            itemStyle: { color: c.selectionFill },
            label: {
              show: !!sel,
              position: 'insideTop',
              distance: 6,
              color: t.color['accent-text'],
              fontSize: 11,
              fontFamily: this.palette.shared.fontFamily.ui,
              formatter: selLabel,
            },
            data: sel ? [[{ xAxis: sel.start }, { xAxis: sel.end }]] : [],
          },
          markLine: {
            silent: true,
            symbol: 'none',
            label: { show: false },
            lineStyle: { color: c.selectionBorder, width: 1.2 },
            data: sel ? [{ xAxis: sel.start }, { xAxis: sel.end }] : [],
          },
          z: 5,
        },
        {
          id: 's-gaps',
          type: 'line',
          xAxisIndex: 0,
          yAxisIndex: 0,
          data: [],
          silent: true,
          markArea: {
            silent: true,
            itemStyle: { color: this.hatchPattern },
            label: {
              show: true,
              position: 'insideTop',
              distance: 24,
              color: t.color['text-tertiary'],
              fontSize: 11,
              fontFamily: this.palette.shared.fontFamily.ui,
              formatter: '视频 PTS 前跳 2.4s（示意）',
            },
            data: [[{ xAxis: 182, name: 'gap' }, { xAxis: 184.4 }]],
          },
          z: 1,
        },
        { id: 's-peaks', type: 'scatter', xAxisIndex: 0, yAxisIndex: 0, data: [], symbol: 'diamond', z: 8 },
        { id: 's-keyframes', type: 'scatter', xAxisIndex: 0, yAxisIndex: 0, data: [], symbol: 'triangle', z: 6 },
      ];
    }

    buildGridAndAxes() {
      const { c, t } = this.palette;
      const g = this.gridGeometry();
      const audioOn = this.visible.audio;
      const self = this;
      const spanSec = Math.max(0.2, this.getVisibleTimes().end - this.getVisibleTimes().start);
      const tickStep = this.niceTimeStep(spanSec);
      const rawAudioMax = Math.max(...this.buckets.map((b) => b.audioKbps), 64) * 1.2;
      const audioMax = Math.ceil(rawAudioMax / 50) * 50;

      return {
        grid: [
          { left: 64, right: 26, top: 34, bottom: g.mainBottom, containLabel: false },
          { left: 64, right: 26, top: g.audioTop, height: audioOn ? g.audioHeight : 1, containLabel: false },
        ],
        xAxis: [
          {
            type: 'value',
            gridIndex: 0,
            min: 0,
            max: this.duration,
            interval: tickStep,
            axisLine: { show: !audioOn, lineStyle: { color: c.axisLineColor } },
            axisTick: { show: false },
            axisLabel: {
              show: !audioOn,
              color: c.axisLabelColor,
              fontSize: px(c.axisFontSize, 11),
              fontFamily: c.axisFontFamily,
              margin: 8,
              formatter: (val) => self.formatAxisTime(val),
            },
            splitLine: { show: false },
          },
          {
            type: 'value',
            gridIndex: 1,
            min: 0,
            max: this.duration,
            interval: tickStep,
            axisLine: { show: true, lineStyle: { color: c.axisLineColor } },
            axisTick: { show: true, lineStyle: { color: c.axisLineColor } },
            axisLabel: {
              show: audioOn,
              color: c.axisLabelColor,
              fontSize: px(c.axisFontSize, 11),
              fontFamily: c.axisFontFamily,
              margin: 7,
              formatter: (val) => self.formatAxisTime(val),
            },
            splitLine: { show: false },
          },
        ],
        yAxis: [
          {
            type: this.logScale ? 'log' : 'value',
            gridIndex: 0,
            min: this.logScale ? 0.05 : 0,
            max: this.logScale ? undefined : undefined,
            scale: true,
            name: '',
            axisLine: { show: false },
            axisTick: { show: false },
            axisLabel: {
              color: c.axisLabelColor,
              fontSize: px(c.axisFontSize, 11),
              fontFamily: c.axisFontFamily,
              margin: 10,
              formatter: (val) => (this.logScale ? String(+val.toFixed(2)) : String(Math.round(val * 10) / 10)),
            },
            splitLine: { show: true, lineStyle: { color: c.gridColor, width: 1 } },
          },
          {
            type: 'value',
            gridIndex: 1,
            min: 0,
            max: audioMax,
            interval: audioMax,
            splitNumber: 1,
            name: '',
            axisLine: { show: false },
            axisTick: { show: false },
            axisLabel: {
              show: audioOn,
              color: c.axisLabelColor,
              fontSize: 11,
              fontFamily: c.axisFontFamily,
              margin: 10,
              formatter: (val) => String(Math.round(val)),
            },
            splitLine: { show: audioOn, lineStyle: { color: c.gridColor, width: 1 } },
          },
        ],
      };
    }

    niceTimeStep(spanSec) {
      const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 180, 300, 600];
      for (const s of steps) {
        if (spanSec / s <= 7) return s;
      }
      return 600;
    }

    applyTickInterval() {
      const spanSec = Math.max(0.2, this.getVisibleTimes().end - this.getVisibleTimes().start);
      const step = this.niceTimeStep(spanSec);
      this.chart.setOption({ xAxis: [{ interval: step }, { interval: step }] });
    }

    formatAxisTime(val) {
      const span = this.getVisibleTimes().end - this.getVisibleTimes().start;
      if (span <= 2) return D.formatClock(val, 2);
      return span < 60 ? D.formatClock(val, 1) : D.formatClock(val, 0);
    }

    buildOption() {
      const { c, t, shared } = this.palette;
      const zoom = this.getZoomPct();
      this.seriesConfigs = this.buildSeries();
      const layout = this.buildGridAndAxes();
      const self = this;

      return {
        animation: false,
        backgroundColor: t.color['bg-canvas'],
        textStyle: { fontFamily: shared.fontFamily.ui, color: t.color['text-primary'] },
        axisPointer: {
          link: [{ xAxisIndex: 'all' }],
          lineStyle: { color: c.cursorColor, width: 1, type: 'dashed' },
          label: { show: false },
        },
        grid: layout.grid,
        xAxis: layout.xAxis,
        yAxis: layout.yAxis,
        dataZoom: [
          {
            type: 'inside',
            xAxisIndex: [0, 1],
            filterMode: 'none',
            start: zoom.start,
            end: zoom.end,
            zoomOnMouseWheel: true,
            moveOnMouseMove: false,
            moveOnMouseWheel: false,
            minValueSpan: Math.min(0.4, this.duration),
          },
          {
            type: 'slider',
            xAxisIndex: [0, 1],
            filterMode: 'none',
            start: zoom.start,
            end: zoom.end,
            left: 64,
            right: 26,
            bottom: 10,
            height: 18,
            borderColor: c.axisLineColor,
            backgroundColor: t.color['bg-well'],
            fillerColor: c.selectionFill,
            brushSelect: false,
            showDetail: false,
            showDataShadow: true,
            realtime: true,
            handleSize: '100%',
            handleStyle: { color: c.selectionBorder, borderColor: c.selectionBorder },
            moveHandleSize: 0,
            emphasis: {
              handleStyle: { color: t.color['accent-text'] },
            },
            dataBackground: {
              lineStyle: { color: c.gapBorder, width: 1, opacity: 0.8 },
              areaStyle: { color: c.gapColor, opacity: 1 },
            },
            selectedDataBackground: {
              lineStyle: { color: c.selectionBorder, width: 1 },
              areaStyle: { color: c.selectionFill },
            },
          },
        ],
        tooltip: {
          trigger: 'axis',
          confine: true,
          show: true,
          transitionDuration: 0,
          backgroundColor: 'transparent',
          borderWidth: 0,
          padding: 0,
          extraCssText: 'box-shadow:none;background:transparent;',
          axisPointer: { type: 'line', lineStyle: { color: c.cursorColor, width: 1, type: 'dashed' } },
          formatter: (params) => self.formatTooltip(params),
        },
        series: this.seriesConfigs,
      };
    }

    formatTooltip(params) {
      const rows = Array.isArray(params) ? params.filter((p) => p && p.data && p.data.meta) : [];
      if (!rows.length) return '';
      const meta = rows[0].data.meta;
      const c = this.palette.t.color;

      const ordered = [];
      for (const id of ['s-video', 's-audio', 's-total']) {
        const found = rows.find((p) => p.seriesId === id);
        if (found) ordered.push(found);
      }

      // Use explicit right-aligned metric lines so the tooltip stays scannable and never crowds.
      const metrics = ordered.map((p) => {
        const label = p.seriesId === 's-video' ? '视频码率' : p.seriesId === 's-audio' ? '音频码率' : '合计码率';
        const val = p.seriesId === 's-video' ? D.formatMbps(meta.videoMbps) : p.seriesId === 's-audio' ? `${meta.audioKbps.toFixed(1)} kbps` : D.formatMbps(meta.totalMbps);
        return `<div class="tt-kv"><span class="tt-k">${swatchFor(this, p.seriesId)}${label}</span><span class="tt-v">${val}</span></div>`;
      }).join('');

      const frameLine = meta.keyframePackets > 0
        ? `<span style="color:${c['accent-text']}">flags: K · 关键帧包 ×${meta.keyframePackets}</span>`
        : `<span>非关键帧包（P/B 需帧扫描）</span>`;

      return `<div class="va-tooltip-surface tt-box">
        <div class="tt-head"><span>${D.formatClock(meta.start, 3)} – ${D.formatClock(meta.end, 3)}</span><span class="tt-tag">${this.bucketSec}s 桶均值</span></div>
        ${metrics}
        <div class="tt-div"></div>
        <div class="tt-meta">视频包 ${D.formatBytes(meta.videoBytes)} · ${meta.videoPackets} 包</div>
        <div class="tt-meta">音频包 ${D.formatBytes(meta.audioBytes)} · ${meta.audioPackets} 包</div>
        <div class="tt-meta">${frameLine}</div>
        <div class="tt-foot">时间基准 ${this.basis.toUpperCase()} · 非瞬时单帧码率</div>
      </div>`;
    }

    applySeries() {
      this.seriesConfigs = this.buildSeries();
      this.injectKeyAndPeakData();
      this.chart.setOption({ series: this.seriesConfigs });
    }

    applyLayout() {
      const layout = this.buildGridAndAxes();
      this.chart.setOption({ grid: layout.grid, xAxis: layout.xAxis, yAxis: layout.yAxis });
      this.applyTickInterval();
    }

    injectKeyAndPeakData() {
      const { c, t } = this.palette;
      const peakSeries = this.seriesConfigs.find((s) => s.id === 's-peaks');
      const kfSeries = this.seriesConfigs.find((s) => s.id === 's-keyframes');

      const vr = this.getVisibleTimes();
      const visibleBuckets = this.buckets.filter((b) => b.end >= vr.start && b.start <= vr.end);
      const plotWidth = Math.max(200, this.el.clientWidth - 90);
      const minGapSec = ((vr.end - vr.start) * 118) / plotWidth;
      const peaks = this.showPeaks
        ? D.findTopPeaks(visibleBuckets, 4, Math.max(minGapSec, this.bucketSec * 2), this.statMetric === 'total' ? 'total' : 'video')
        : [];
      peakSeries.data = peaks.map((p) => ({ value: [p.time, p.value], peak: p }));
      peakSeries.itemStyle = { color: c.peakColor, borderColor: c.bg, borderWidth: 1.5 };
      peakSeries.symbolSize = 8;
      peakSeries.label = {
        show: true,
        position: 'top',
        distance: 7,
        color: t.color['text-secondary'],
        backgroundColor: c.bg,
        padding: [1, 3],
        borderRadius: 2,
        fontSize: 11,
        fontFamily: this.palette.shared.fontFamily.mono,
        formatter: (p) => `${Number(p.value[1]).toFixed(1)}`,
      };

      const kfItems = visibleBuckets.filter((b) => b.keyframePackets > 0);
      const showKfScatter = this.showKeyframes && kfItems.length > 0 && kfItems.length <= 80;
      if (showKfScatter) {
        kfSeries.data = kfItems.map((b) => ({ value: [b.start, 0], meta: b }));
        kfSeries.symbolSize = 6;
        kfSeries.symbolOffset = [0, -4];
        kfSeries.itemStyle = { color: t.color['accent'] };
      } else {
        kfSeries.data = [];
      }
      if (this.opts.onKfDensity) this.opts.onKfDensity(kfItems.length, showKfScatter);
    }

    refreshSelectionSeries() {
      if (!this.seriesConfigs.length) return;
      const sel = this.selection;
      const areaSeries = this.seriesConfigs.find((s) => s.id === 's-selection');
      areaSeries.markArea.data = sel ? [[{ xAxis: sel.start }, { xAxis: sel.end }]] : [];
      areaSeries.markArea.label.show = !!sel;
      areaSeries.markArea.label.formatter = sel ? `${D.formatClock(sel.start, 1)} – ${D.formatClock(sel.end, 1)}（${(sel.end - sel.start).toFixed(1)} s）` : '';
      areaSeries.markLine.data = sel ? [{ xAxis: sel.start }, { xAxis: sel.end }] : [];
      this.chart.setOption({ series: this.seriesConfigs });
    }

    refreshPeaks() {
      if (!this.seriesConfigs.length) return;
      this.injectKeyAndPeakData();
      this.chart.setOption({ series: this.seriesConfigs });
    }

    render(options) {
      if (options && options.preserveZoom === false) {
        // Full reset.
        this.chart.setOption(this.buildOption(), { notMerge: true });
      } else {
        this.chart.setOption(this.buildOption(), { notMerge: true });
      }
      this.applyTickInterval();
      this.injectKeyAndPeakData();
      this.applySeries();
      this.emitVisibleRange();
    }

    setSelection(sel, emit) {
      this.selection = sel;
      this.applySeries();
      if (emit !== false && this.opts.onSelectionChange) {
        this.opts.onSelectionChange(sel);
      }
    }

    setSelectionAndZoom(sel) {
      this.setSelection(sel, true);
      if (sel) {
        const span = sel.end - sel.start;
        const pad = Math.max(span * 0.35, 2);
        const vs = this.getVisibleTimes();
        if (sel.start < vs.start || sel.end > vs.end) {
          this.setZoomSeconds(Math.max(0, sel.start - pad), Math.min(this.duration, sel.end + pad));
        }
      }
    }

    emitVisibleRange() {
      if (this.opts.onVisibleRangeChange) this.opts.onVisibleRangeChange(this.getVisibleTimes());
    }

    isInMainPlot(clientX, clientY) {
      const rect = this.el.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const g = this.gridGeometry();
      return x >= 64 && x <= this.el.clientWidth - 26 && y >= 34 && y <= g.mainPlotBottom;
    }

    pixelToTime(clientX) {
      const rect = this.el.getBoundingClientRect();
      const x = clientX - rect.left;
      const val = this.chart.convertFromPixel({ gridIndex: 0 }, [x, 100]);
      const t = Array.isArray(val) ? val[0] : val;
      return Math.max(0, Math.min(this.duration, Number(t) || 0));
    }

    bindEvents() {
      this.chart.on('datazoom', () => {
        cancelAnimationFrame(this.zoomRaf);
        this.zoomRaf = requestAnimationFrame(() => {
          this.applyTickInterval();
          this.refreshPeaks();
          this.emitVisibleRange();
        });
      });

      this.chart.on('updateAxisPointer', (event) => {
        if (this.drag) return;
        if (event.dataIndexInside !== undefined && this.buckets[event.dataIndexInside] && this.opts.onProbe) {
          this.opts.onProbe(this.buckets[event.dataIndexInside]);
        }
      });

      this.el.addEventListener('mouseleave', () => {
        if (!this.drag && this.opts.onProbeLeave) this.opts.onProbeLeave();
      });

      this.el.addEventListener('wheel', (e) => {
        if (!e.shiftKey || !this.isInMainPlot(e.clientX, e.clientY)) return;
        e.preventDefault();
        e.stopPropagation();
        const span = this.getVisibleTimes().end - this.getVisibleTimes().start;
        this.panSeconds(Math.sign(e.deltaY) * span * 0.12);
      }, { capture: true, passive: false });

      this.el.addEventListener('pointerdown', (e) => {
        if (!this.isInMainPlot(e.clientX, e.clientY)) return;
        const isPan = e.button === 1 || (e.button === 0 && this.spacePressed);
        const isBrush = e.button === 0 && !this.spacePressed;
        if (!isPan && !isBrush) return;
        e.preventDefault();
        e.stopPropagation();
        this.drag = { mode: isPan ? 'pan' : 'brush', startX: e.clientX, startY: e.clientY, lastX: e.clientX, moved: false, rawStart: this.pixelToTime(e.clientX), rawEnd: this.pixelToTime(e.clientX) };
        this.chart.dispatchAction({ type: 'hideTip' });
        try { this.el.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      }, { capture: true });

      this.el.addEventListener('pointermove', (e) => {
        if (!this.drag) return;
        const d = this.drag;
        if (Math.abs(e.clientX - d.startX) > 3) d.moved = true;
        if (d.mode === 'brush') {
          d.rawEnd = this.pixelToTime(e.clientX);
          const snap = D.snapRangeToBuckets(this.buckets, Math.min(d.rawStart, d.rawEnd), Math.max(d.rawStart, d.rawEnd), this.duration);
          this.selection = snap;
          this.refreshSelectionSeries();
          if (this.opts.onSelectionChange) this.opts.onSelectionChange(snap, true);
        } else {
          const dxTime = this.pixelToTime(d.lastX) - this.pixelToTime(e.clientX);
          d.lastX = e.clientX;
          if (d.moved) this.panSeconds(dxTime);
        }
      }, { capture: true });

      const finishDrag = (e) => {
        if (!this.drag) return;
        const d = this.drag;
        this.drag = null;
        try { this.el.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        if (d.mode === 'brush') {
          if (!d.moved || Math.abs(d.rawEnd - d.rawStart) < this.bucketSec * 0.5) {
            this.setSelection(null, true);
          } else {
            const snap = D.snapRangeToBuckets(this.buckets, Math.min(d.rawStart, d.rawEnd), Math.max(d.rawStart, d.rawEnd), this.duration);
            this.setSelection(snap, true);
          }
        }
      };
      this.el.addEventListener('pointerup', finishDrag, { capture: true });
      this.el.addEventListener('pointercancel', finishDrag, { capture: true });

      this.el.addEventListener('dblclick', () => this.resetZoom());

      this.chart.on('click', (params) => {
        if (params.seriesId === 's-peaks' && params.data && params.data.peak) {
          const p = params.data.peak;
          this.setSelectionAndZoom({ start: p.time, end: p.end });
        } else if (params.seriesId === 's-keyframes' && params.data && params.data.meta) {
          const b = params.data.meta;
          this.setSelectionAndZoom({ start: b.start, end: b.end });
        }
      });
    }
  }

  function swatchFor(chart, id) {
    const c = chart.palette.t.color;
    const color = id === 's-video' ? c['chart-video'] : id === 's-audio' ? c['chart-audio'] : c['chart-total'];
    const borderStyle = id === 's-audio' ? 'dashed' : 'solid';
    return `<span style="display:inline-block;width:12px;border-top:2px ${borderStyle} ${color};margin-right:6px;vertical-align:middle"></span>`;
  }

  root.VABitrateChart = BitrateChart;
})(typeof globalThis !== 'undefined' ? globalThis : window);
