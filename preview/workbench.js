/* Page controller for Stage-2 workbench preview. No filesystem or network analysis is performed. */
(function () {
  'use strict';

  const D = window.VADemoData;
  const I = window.VAIcons.icon;
  const { createToast, ModalManager, MenuBar } = window.VAUIKit;
  const $ = (id) => document.getElementById(id);
  const setText = (id, v) => { const el = $(id); if (el) el.textContent = v; };
  const numFmt = (n) => Number(n || 0).toLocaleString('en-US');

  const params = new URLSearchParams(window.location.search);
  const modals = new ModalManager();
  const toast = createToast($('toast'));

  const state = {
    theme: params.get('theme') === 'light' ? 'light' : 'dark',
    mode: 'sample', // 'sample' | 'local-basic'
    profileId: 'sample-hevc-hdr',
    localFile: null,
    sampleCache: {},
    buckets: [],
    bucketSec: 1,
    basis: 'pts',
    statMetric: 'video',
    visible: { video: true, audio: true, total: false },
    activeView: 'bitrate',
    showFill: false,
    logScale: false,
    showKeyframes: false,
    recentIds: D.PROFILES.map((p) => p.id),
    peakMode: 'top',
    peakItems: [],
    csvText: '',
    taskTimer: null,
    taskPct: 0,
    probeIndex: -1,
    probeRaf: null,
    peakRaf: null,
  };

  function getSample(id) {
    if (!state.sampleCache[id]) state.sampleCache[id] = D.generateMaster(id);
    return state.sampleCache[id];
  }

  const chart = new window.VABitrateChart($('bitrate-chart'), {
    onSelectionChange: () => {
      updateStatsUI();
    },
    onVisibleRangeChange: (vr) => {
      const span = vr.end - vr.start;
      const isGlobal = span >= chart.duration * 0.998;
      setText('visible-range-label', `可视 ${D.formatClock(vr.start, 1)} – ${D.formatClock(vr.end, 1)} · ${isGlobal ? '全局视图' : `局部视图 (${(span / chart.duration * 100).toFixed(1)}%)`}`);
      cancelAnimationFrame(state.peakRaf);
      state.peakRaf = requestAnimationFrame(() => {
        if (!$('ipanel-peaks').hidden) renderPeakList();
      });
    },
    onProbe: (b) => {
      if (state.mode !== 'sample') return;
      cancelAnimationFrame(state.probeRaf);
      state.probeRaf = requestAnimationFrame(() => updateProbe(b));
    },
    onProbeLeave: () => {
      setText('probe-hint', '已离开曲线');
    },
    onKfDensity: (count, shown) => {
      if (state.activeView !== 'gop') return;
      setText('chart-subtitle', shown
        ? `已显示 ${count} 个关键帧桶刻度 (flags: K) · 点击三角查看单桶 GOP 统计`
        : `可视窗口含 ${count} 个关键帧桶 · 密度过高不画重叠标记，放大至 ≤80 个显示逐桶刻度`);
    },
  });

  document.addEventListener('va:modal-open', () => {
    if (chart && chart.chart) chart.chart.dispatchAction({ type: 'hideTip' });
  });

  function mountIcons() {
    $('brand-slot').innerHTML = `${I('activity', 16)}<span>Video Analyzer</span><span class="win-preview-tag">视觉预览 · flight-deck 基底</span>`;
    $('win-min').innerHTML = I('minus', 15);
    $('win-max').innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="1.5"/></svg>`;
    $('win-close').innerHTML = I('x', 15);
    $('file-icon-slot').innerHTML = I('file-video', 15);
    $('empty-icon').innerHTML = I('folder-open', 24);
    $('btn-reload').innerHTML = I('refresh', 16);
    $('btn-zoom-in').innerHTML = I('zoom-in', 16);
    $('btn-zoom-out').innerHTML = I('zoom-out', 16);
    $('btn-open').innerHTML = `${I('folder-open', 16)}<span>打开视频</span>`;
    $('btn-export').innerHTML = `${I('download', 14)}<span>导出 CSV</span>`;
    $('btn-side-open').innerHTML = `${I('folder-open', 15)}<span>拖入视频，或点击导入</span>`;
    document.querySelectorAll('button.va-icon-btn[data-close-modal]').forEach((b) => { b.innerHTML = I('x', 16); });

    const navIcons = { bitrate: 'chart', gop: 'film', packets: 'layers', audio: 'audio' };
    document.querySelectorAll('.side-nav-item').forEach((btn) => {
      const key = btn.dataset.view;
      btn.innerHTML = `${I(navIcons[key] || 'chart', 15)}<span>${btn.textContent}</span>`;
    });
  }

  function applyTheme(name) {
    state.theme = name;
    document.documentElement.setAttribute('data-theme', name);
    $('btn-theme').innerHTML = `${I(name === 'dark' ? 'moon' : 'sun', 14)}<span>${name === 'dark' ? '深色' : '浅色'}</span>`;
    setText('theme-label', name === 'dark' ? '深色优先 · 已启用' : '浅色主题 · 同源 Token');
    if (chart.palette) {
      chart.setTokens(name);
      chart.render();
    }
  }

  function toggleSeries(key, force) {
    const next = typeof force === 'boolean' ? force : !state.visible[key];
    state.visible[key] = next;
    chart.setVisible({ [key]: next });
    $(`toggle-${key}`).setAttribute('aria-pressed', next ? 'true' : 'false');
    if (key === 'audio') {
      chart.applyLayout();
      document.body.classList.toggle('audio-lane-off', !next);
    }
    chart.applySeries();
    updateStatsUI();
    if (!state.visible.video && !state.visible.audio && !state.visible.total) {
      toast('三条曲线均已隐藏，点击上方开关或按 V / A / T 恢复');
    }
  }

  function updateProbe(b) {
    if (!b || state.mode !== 'sample') return;
    state.probeIndex = b.index;
    setText('probe-hint', b.gapVideo ? '断档空桶' : '桶均值');
    setText('probe-time', `${D.formatClock(b.start, 3)} s`);
    setText('probe-video', `${b.videoMbps.toFixed(3)} Mbps`);
    setText('probe-audio', `${b.audioKbps.toFixed(2)} kbps`);
    setText('probe-total', `${b.totalMbps.toFixed(3)} Mbps`);
    setText('probe-size', D.formatBytes(b.videoBytes));
    setText('probe-flag', b.videoBytes === 0 ? '无视频包（断档）' : b.keyframePackets > 0 ? `关键帧包 K ×${b.keyframePackets}` : '非 K（P/B 未展开）');
    setText('status-center', `探针 ${D.formatClock(b.start, 3)} · 视频 ${D.formatMbps(b.videoMbps)} · 音频 ${b.audioKbps.toFixed(1)} kbps · ${b.keyframePackets > 0 ? '关键帧桶' : '普通桶'}`);
  }

  function bucketsInSelection() {
    const sel = chart.selection;
    if (!sel) return state.buckets;
    return state.buckets.filter((b) => b.end > sel.start + 1e-6 && b.start < sel.end - 1e-6);
  }

  function splitBytes(bytes) {
    if (bytes >= 1e6) return { value: (bytes / 1e6).toFixed(1), unit: 'MB' };
    if (bytes >= 1e3) return { value: (bytes / 1e3).toFixed(1), unit: 'KB' };
    return { value: String(Math.round(bytes)), unit: 'B' };
  }

  function updateStatsUI() {
    if (state.mode !== 'sample' || !state.buckets.length) {
      ['stat-avg', 'stat-peak', 'stat-min', 'stat-bytes', 'stat-duration'].forEach((id) => setText(id, '—'));
      ['sel-duration', 'sel-video-avg', 'sel-audio-avg', 'sel-total-avg', 'sel-peak', 'sel-min', 'sel-bytes', 'sel-packets', 'sel-keyframes', 'sel-gop'].forEach((id) => setText(id, '—'));
      setText('stat-bytes-unit', '');
      setText('stat-peak-time', '');
      setText('stat-packet-count', '');
      setText('stat-kf-count', '');
      setText('stat-scope-hint', '未分析');
      setText('sel-state-badge', '未分析');
      $('btn-inspect-clear').disabled = true;
      return;
    }

    const sel = chart.selection;
    const list = bucketsInSelection();
    const st = D.statsForBuckets(list);
    const isTotal = state.statMetric === 'total';
    const avgVal = isTotal ? st.totalAvgMbps : st.videoAvgMbps;
    const peakVal = isTotal ? st.maxTotalMbps : st.maxVideoMbps;
    const peakTime = isTotal ? st.maxTotalTime : st.maxVideoTime;

    setText('stat-label-avg', `${sel ? '选区' : '全片'}平均码率（${isTotal ? '视音频合计' : '视频包'}）`);
    setText('stat-avg', avgVal.toFixed(2));
    setText('stat-avg-unit', 'Mbps');
    setText('stat-peak', peakVal.toFixed(2));
    setText('stat-peak-time', `@ ${D.formatClock(peakTime, 1)}`);
    setText('stat-min', st.minVideoMbps.toFixed(2));
    const bFmt = splitBytes(st.totalBytes);
    setText('stat-bytes', bFmt.value);
    setText('stat-bytes-unit', bFmt.unit);
    setText('stat-packet-count', `· ${(st.totalPackets / 1000).toFixed(1)}k 包`);
    setText('stat-duration', st.durationSec.toFixed(1));
    setText('stat-kf-count', `· K ×${st.keyframePackets}`);

    const badge = $('sel-state-badge');
    badge.textContent = sel ? '选区' : '全片';
    badge.className = sel ? 'va-badge va-badge--accent' : 'va-badge';

    setText('sel-duration', `${st.durationSec.toFixed(3)} s`);
    setText('sel-video-avg', `${st.videoAvgMbps.toFixed(3)} Mbps`);
    setText('sel-audio-avg', `${st.audioAvgKbps.toFixed(2)} kbps`);
    setText('sel-total-avg', `${st.totalAvgMbps.toFixed(3)} Mbps`);
    setText('sel-peak', `${(isTotal ? st.maxTotalMbps : st.maxVideoMbps).toFixed(2)} Mbps @ ${D.formatClock(peakTime, 1)}`);
    setText('sel-min', `${st.minVideoMbps.toFixed(3)} Mbps`);
    setText('sel-bytes', D.formatBytes(st.totalBytes));
    setText('sel-packets', numFmt(st.totalPackets));
    setText('sel-keyframes', `${st.keyframePackets} 个（${(st.zeroVideoBuckets)} 个空桶）`);
    setText('sel-gop', st.avgGopSec > 0 ? `${st.avgGopSec.toFixed(3)} s` : '—');

    $('selection-pill').hidden = !sel;
    $('btn-clear-selection').hidden = !sel;
    if (sel) {
      setText('selection-pill', `选区 ${D.formatClock(sel.start, 2)} – ${D.formatClock(sel.end, 2)} · 均值 ${avgVal.toFixed(2)} Mbps`);
    }
    $('btn-inspect-clear').disabled = !sel;
  }

  function renderFileMeta() {
    const badge = $('sample-badge');
    if (state.mode !== 'sample') {
      const f = state.localFile;
      const ext = (f.name.split('.').pop() || '').toUpperCase();
      setText('file-name', f.name);
      setText('win-doc-title', `${f.name} — 已选本机文件（未分析）`);
      badge.textContent = '本机真实文件 · 仅基础属性';
      badge.className = 'va-badge va-badge--info';
      setText('meta-container', `.${ext} 扩展名（容器待识别）`);
      setText('meta-codec', '编码待后端分析');
      setText('meta-resolution', '—');
      setText('meta-fps', '—');
      setText('meta-duration', '—');
      setText('meta-video-avg', '视频均值 —');
      setText('meta-audio-avg', '音频 —');
      setText('meta-container-rate', '容器均值 —');
      setText('codec-mode-hint', '真实基础属性');
      setText('c-name', f.name);
      setText('c-size', `${D.formatBytes(f.size)} (${f.size} B)`);
      setText('c-format', `.${ext}（待 FFprobe 确认容器）`);
      setText('c-br', '—（未分析）');
      setText('c-duration', '—');
      ['c-v-codec', 'c-v-res', 'c-v-fps', 'c-v-pix', 'c-v-color', 'c-v-gop', 'c-a-codec', 'c-a-br', 'c-a-sr', 'c-a-ch'].forEach((id) => setText(id, '待 Rust / FFprobe 分析'));
      return;
    }

    const sample = getSample(state.profileId);
    const p = sample.profile;
    const full = D.statsForBuckets(state.buckets);
    const containerAvg = (full.videoAvgMbps + full.audioAvgKbps / 1000) * (1 + p.containerOverhead);
    setText('file-name', p.name);
    setText('win-doc-title', `${p.name} — 示意样本`);
    badge.textContent = '设计示意数据';
    badge.className = 'va-badge va-badge--caution';
    setText('meta-container', p.container);
    setText('meta-codec', p.codec);
    setText('meta-resolution', p.resolution);
    setText('meta-fps', p.fps);
    setText('meta-duration', D.formatClock(sample.duration, 0));
    setText('meta-video-avg', `视频均值 ${full.videoAvgMbps.toFixed(2)} Mbps`);
    setText('meta-audio-avg', `音频 ${full.audioAvgKbps.toFixed(0)} kbps`);
    setText('meta-container-rate', `容器均值 ${containerAvg.toFixed(2)} Mbps`);

    setText('codec-mode-hint', '示意参数');
    setText('c-name', p.name);
    setText('c-size', p.sizeLabel);
    setText('c-format', p.container);
    setText('c-br', `${containerAvg.toFixed(2)} Mbps（含封装）`);
    setText('c-duration', `${D.formatClock(sample.duration, 0)}（${sample.duration}s）`);
    setText('c-v-codec', p.codec);
    setText('c-v-res', p.resolution);
    setText('c-v-fps', p.fps);
    setText('c-v-pix', p.pixFmt);
    setText('c-v-color', p.color);
    setText('c-v-gop', `${full.avgGopSec.toFixed(3)} s`);
    setText('c-a-codec', p.audioCodec);
    setText('c-a-br', `${full.audioAvgKbps.toFixed(1)} kbps`);
    setText('c-a-sr', p.sampleRate);
    setText('c-a-ch', p.channels);
  }

  function loadSample(id, announce) {
    stopTaskSimulation(false);
    state.mode = 'sample';
    state.profileId = id;
    if (!state.recentIds.includes(id)) state.recentIds.unshift(id);
    $('empty-overlay').hidden = true;
    reaggregateAndRender(true);
    renderRecent();
    if (announce !== false) toast(`已载入示意样本：${getSample(id).profile.name}（非真实分析结果）`);
  }

  function reaggregateAndRender(resetZoom) {
    const sample = getSample(state.profileId);
    state.buckets = D.aggregateBuckets(sample, state.bucketSec, state.basis);
    state.probeIndex = -1;
    chart.setData(state.buckets, sample.duration, state.bucketSec, state.basis);
    chart.showKeyframes = state.showKeyframes;
    chart.setTokens(state.theme);
    chart.render({ preserveZoom: !resetZoom });
    if (resetZoom) chart.resetZoom();
    chart.setStatMetric(state.statMetric);
    chart.showFill = state.showFill;
    chart.logScale = state.logScale;
    chart.applySeries();
    updateBasisButtons();
    setText('chart-subtitle', `${state.basis.toUpperCase()} ${state.basis === 'pts' ? '播放时间轴' : '解码时间轴（示意重排偏移）'} · ${state.bucketSec} s 桶均值 · 精确折线${state.showFill ? ' · 平底淡填充' : ''}${state.logScale ? ' · 对数纵轴' : ''}`);
    renderFileMeta();
    updateStatsUI();
    renderPeakList();
  }

  function renderRecent() {
    const rootEl = $('recent-list');
    rootEl.innerHTML = '';
    if (!state.recentIds.length) {
      rootEl.innerHTML = '<div class="side-empty">暂无最近记录（未写磁盘）</div>';
      return;
    }
    const ids = [...state.recentIds].sort((a, b) => (a === state.profileId ? -1 : b === state.profileId ? 1 : 0));
    for (const id of ids) {
      const p = (D.PROFILES.find((x) => x.id === id) || D.PROFILES[0]);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `recent-item${state.mode === 'sample' && id === state.profileId ? ' is-active' : ''}`;
      btn.dataset.profileId = id;
      btn.innerHTML = `<span class="recent-name">${p.name}</span><span class="recent-meta">${p.codec} · ${p.resolution} · 示意</span>`;
      btn.addEventListener('click', () => loadSample(id));
      rootEl.appendChild(btn);
    }
  }

  function handleRealFile(file) {
    if (!file) return;
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const allowed = ['mp4', 'mkv', 'mov', 'webm', 'avi', 'ts', 'm4v'];
    if (!allowed.includes(ext) && !(file.type && file.type.startsWith('video/'))) {
      toast(`不支持该文件类型（.${ext}）：支持 MP4 / MKV / MOV / WebM / AVI / TS / M4V`);
      return;
    }
    stopTaskSimulation(false);
    state.mode = 'local-basic';
    state.localFile = { name: file.name, size: file.size };
    chart.setSelection(null, false);
    renderFileMeta();
    updateStatsUI();
    setText('empty-title', '已读取真实文件的基础属性（未执行码率分析）');
    setText('empty-desc', `${file.name} · 大小 ${D.formatBytes(file.size)}（${numFmt(file.size)} 字节，浏览器 File API 真实读取）。当前 HTML 预览未连接 Rust / FFprobe 后端，因此不展示任何属于该文件的示意曲线或编码参数。`);
    $('btn-back-sample').hidden = false;
    $('empty-overlay').hidden = false;
    modals.close('modal-open');
    setText('status-center', `已选真实文件：${file.name} · 码率与编码字段等待 Tauri 后端`);
    setText('status-text', '本机文件基础属性已读取 · 未伪造分析结果');
    toast(`已读取 ${file.name}（${D.formatBytes(file.size)}）；示意曲线已隐藏`, 3800);
  }

  function selectInspectorTab(tab) {
    document.querySelectorAll('[data-itab]').forEach((b) => b.setAttribute('aria-selected', b.dataset.itab === tab ? 'true' : 'false'));
    $('ipanel-detail').hidden = tab !== 'detail';
    $('ipanel-peaks').hidden = tab !== 'peaks';
    $('ipanel-codec').hidden = tab !== 'codec';
    if (tab === 'peaks') renderPeakList();
  }

  function selectNavView(view) {
    state.activeView = view;
    document.querySelectorAll('.side-nav-item').forEach((b) => b.classList.toggle('is-active', b.dataset.view === view));
    if (state.mode !== 'sample') {
      toast('本机文件尚未接入 FFprobe 分析后端，切换回示意样本可预览该视图');
      return;
    }
    state.showKeyframes = view === 'gop';
    chart.showKeyframes = state.showKeyframes;
    if (view === 'gop') {
      chart.showPeaks = false;
      if (state.bucketSec > 0.5) {
        state.bucketSec = 0.5;
        $('sel-bucket').value = '0.5';
        reaggregateAndRender(false);
      }
      chart.showKeyframes = true;
      setText('chart-title', '关键帧与 GOP 分布');
      setText('chart-subtitle', `三角刻度 = 关键帧数据包 (flags: K) · ${state.basis.toUpperCase()} 时间轴`);
      chart.refreshPeaks();
      selectInspectorTab('detail');
    } else if (view === 'audio') {
      chart.showPeaks = true;
      if (!state.visible.audio) toggleSeries('audio', true);
      setText('chart-title', '音频码率与视频对照');
      setText('chart-subtitle', '音频独立 kbps 泳道 · 与主时间轴同步缩放平移');
      selectInspectorTab('detail');
    } else if (view === 'packets') {
      chart.showPeaks = false;
      setText('chart-title', '数据包统计（桶聚合）');
      setText('chart-subtitle', '悬停读取视频/音频包数与字节 · 右侧查看包总量与关键帧计数');
      selectInspectorTab('detail');
    } else {
      chart.showPeaks = true;
      setText('chart-title', '码率曲线');
      reaggregateAndRender(false);
      selectInspectorTab('detail');
      return;
    }
    chart.applySeries();
  }

  function renderPeakList() {
    if (state.mode !== 'sample' || !state.buckets.length) {
      $('peak-list').innerHTML = '<div class="side-empty">暂无可用于峰值定位的分析数据。</div>';
      return;
    }
    const vr = chart.getVisibleTimes();
    const slice = state.buckets.filter((b) => b.end > vr.start && b.start < vr.end);
    const metric = state.statMetric === 'total' ? 'total' : 'video';
    let items = [];
    if (state.peakMode === 'top') {
      items = D.findTopPeaks(slice, 12, Math.max(3, state.bucketSec * 3), metric).map((p) => ({
        ...p, label: metric === 'total' ? '所选流合计桶峰值' : '视频桶峰值', sub: `桶宽 ${state.bucketSec}s · 点击框选并聚焦`,
      }));
      setText('peak-caption', `当前可视窗口 Top 12（${metric === 'total' ? '合计码率' : '视频码率'}）· 点击行定位并选区`);
    } else if (state.peakMode === 'jump') {
      items = D.findJumps(slice, 12).map((j) => ({
        ...j, label: `${D.formatClock(j.time, 1)} 起突增`, sub: `较前一桶 +${j.delta.toFixed(2)} Mbps（突发画面/特效候选）`,
      }));
      setText('peak-caption', `按相邻桶正差分 Δ 排序 · 定位前后两个桶便于对比`);
    } else {
      items = D.findFluctuations(slice, Math.max(4, state.bucketSec * 8), 12).map((f) => ({
        ...f, valueLabel: f.cv.toFixed(2), label: `${D.formatClock(f.start, 0)} – ${D.formatClock(f.end, 0)}`, sub: `均值 ${f.mean.toFixed(1)} Mbps · σ ${f.std.toFixed(1)}`,
      }));
      setText('peak-caption', '按窗口变异系数 CV = σ/μ 排序（波动最剧烈片段）· 点击选中窗口');
    }
    state.peakItems = items;

    const rootEl = $('peak-list');
    rootEl.innerHTML = '';
    items.forEach((it, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'peak-row';
      btn.dataset.peakIdx = String(idx);
      const rightVal = it.kind === 'fluct' ? it.cv.toFixed(2) : it.value.toFixed(1);
      const rightUnit = it.kind === 'fluct' ? 'CV' : 'Mbps';
      const title = it.kind === 'fluct' ? `${D.formatClock(it.start, 0)} – ${D.formatClock(it.end, 0)}` : D.formatClock(it.time, 2);
      const sub = it.kind === 'fluct'
        ? `均值 ${it.mean.toFixed(1)} Mbps · σ ${it.std.toFixed(1)}`
        : it.kind === 'jump'
          ? `突增 +${it.delta.toFixed(2)} Mbps · 点击对比前后桶`
          : `桶宽 ${state.bucketSec}s · 点击框选并聚焦`;
      btn.innerHTML = `<div><div class="peak-time va-mono">${title}</div><div class="peak-sub">${sub}</div></div><div class="va-num"><span class="peak-val va-mono">${rightVal}</span><span class="peak-unit">${rightUnit}</span></div>`;
      btn.addEventListener('click', () => locatePeakItem(it, btn));
      rootEl.appendChild(btn);
    });
    if (!items.length) rootEl.innerHTML = '<div class="side-empty">当前可视范围内未检出符合条件的片段，可缩小局部视图。</div>';
  }

  function locatePeakItem(it, btnEl) {
    document.querySelectorAll('.peak-row.is-selected').forEach((b) => b.classList.remove('is-selected'));
    if (btnEl) btnEl.classList.add('is-selected');
    let start = it.start !== undefined ? it.start : it.time;
    let end = it.end !== undefined ? it.end : it.time + state.bucketSec;
    if (it.kind === 'jump') start = Math.max(0, it.time - state.bucketSec);
    const sel = D.snapRangeToBuckets(state.buckets, start, end, chart.duration);
    chart.setSelection(sel, true);
    const span = sel.end - sel.start;
    const pad = Math.max(span * 2.5, 6);
    chart.setZoomSeconds(Math.max(0, sel.start - pad), Math.min(chart.duration, sel.end + pad));
    if (chart.statMetric) updateStatsUI();
  }

  function jumpPeakCommand(which) {
    if (state.mode !== 'sample' || !state.buckets.length) return;
    const all = D.findTopPeaks(state.buckets, 40, Math.max(3, state.bucketSec * 3), state.statMetric);
    if (!all.length) return;
    let target = all[0];
    if (which !== 'max') {
      const sorted = [...all].sort((a, b) => a.time - b.time);
      const vs = chart.getVisibleTimes();
      const center = (vs.start + vs.end) / 2;
      if (which === 'next') target = sorted.find((p) => p.time > center + 0.01) || sorted[0];
      else {
        const rev = [...sorted].reverse();
        target = rev.find((p) => p.time < center - 0.01) || sorted[sorted.length - 1];
      }
    }
    const sel = D.snapRangeToBuckets(state.buckets, target.time, target.end, chart.duration);
    chart.setSelection(sel, true);
    const focusWin = 24;
    chart.setZoomSeconds(Math.max(0, target.time - focusWin / 2), Math.min(chart.duration, target.end + focusWin / 2));
    selectInspectorTab('detail');
    toast(`已定位${which === 'max' ? '最高' : ''}峰值：${D.formatClock(target.time, 1)} · ${target.value.toFixed(2)} Mbps`);
  }

  function buildCsvText() {
    const sel = chart.selection;
    const list = sel ? bucketsInSelection() : state.buckets;
    const header = 'start_s,end_s,duration_s,video_mbps,audio_kbps,total_mbps,video_bytes,audio_bytes,video_packets,audio_packets,keyframe_packets,video_gap\n';
    const rows = list.map((b) => [
      b.start.toFixed(4), b.end.toFixed(4), b.duration.toFixed(4), b.videoMbps.toFixed(6), b.audioKbps.toFixed(4), b.totalMbps.toFixed(6),
      b.videoBytes, b.audioBytes, b.videoPackets, b.audioPackets, b.keyframePackets, b.gapVideo ? 1 : 0,
    ].join(','));
    state.csvText = header + rows.join('\n') + '\n';
    const scopeLabel = sel ? `选区 ${D.formatClock(sel.start, 2)} – ${D.formatClock(sel.end, 2)}` : '全片（或当前时间范围）';
    setText('export-summary', `示意样本桶数据 · ${scopeLabel} · 桶宽 ${state.bucketSec}s · 共 ${list.length} 行数据。此 CSV 明确属于设计示意数据。`);
    const previewLines = state.csvText.trim().split('\n');
    const shown = previewLines.slice(0, 40).join('\n');
    $('csv-preview').textContent = previewLines.length > 41 ? `${shown}\n…（其余 ${previewLines.length - 41} 行已生成，点击“复制 CSV 文本”获取完整内容）` : shown;
    modals.open('modal-export');
  }

  async function copyCsv() {
    try {
      await navigator.clipboard.writeText(state.csvText);
      toast('已复制完整 CSV 到剪贴板');
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = state.csvText;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); toast('已复制 CSV 到剪贴板'); }
      catch (err) { $('csv-preview').textContent = state.csvText; toast('自动复制受限：已载入完整 CSV，请全选后 Ctrl+C'); }
      document.body.removeChild(ta);
    }
  }

  function startTaskSimulation() {
    stopTaskSimulation(false);
    if (state.mode !== 'sample') {
      toast('真实文件分析需接入 Tauri + FFprobe 后端；当前预览只演示示意样本的分析进度');
      return;
    }
    state.taskPct = 0;
    $('status-progress-wrap').hidden = false;
    $('btn-reload').disabled = true;
    $('status-dot').className = 'va-dot va-dot--info';
    updateTaskProgressDom();
    state.taskTimer = setInterval(() => {
      state.taskPct = Math.min(100, state.taskPct + 4);
      updateTaskProgressDom();
      if (state.taskPct >= 100) {
        clearInterval(state.taskTimer);
        state.taskTimer = null;
        $('status-dot').className = 'va-dot va-dot--ok';
        setText('status-text', '分析完成（示意模型）· 未调用 FFprobe');
        setText('status-center', '数据包聚合完成 · 结果来自固定种子示意样本');
        setTimeout(() => {
          $('status-progress-wrap').hidden = true;
        }, 450);
        $('btn-reload').disabled = false;
        reaggregateAndRender(false);
      }
    }, 80);
  }

  function updateTaskProgressDom() {
    const pct = state.taskPct;
    $('status-progress-bar').style.setProperty('--va-progress-value', `${pct}%`);
    $('status-progress-bar').style.width = `${pct}%`;
    setText('status-progress-pct', `${pct}%`);
    const phase = pct < 25 ? '读取容器与流索引' : pct < 78 ? '解析视音频数据包' : '计算桶码率与统计';
    setText('status-text', `${phase}（界面演示）`);
  }

  function stopTaskSimulation(showMessage) {
    if (state.taskTimer) {
      clearInterval(state.taskTimer);
      state.taskTimer = null;
    }
    $('status-progress-wrap').hidden = true;
    $('btn-reload').disabled = false;
    if (showMessage !== false) {
      $('status-dot').className = 'va-dot va-dot--caution';
      setText('status-text', '已取消分析（任务已终止，未修改任何文件）');
      toast('已取消分析任务');
    }
  }

  /* FFmpeg manager UI state machine — UI only, background-safe timers. */
  const ff = { timer: null, running: false, phase: 'idle', elapsed: 0, lastTs: 0, scenario: 'ready', downloadStartPct: 0 };

  function setBadge(elId, text, kind) {
    const el = $(elId);
    el.textContent = text;
    el.className = kind ? `va-badge va-badge--${kind}` : 'va-badge';
  }

  function setBar(progressId, pct, stateKind) {
    const el = $(progressId);
    el.classList.toggle('is-indeterminate', stateKind === 'indeterminate');
    el.classList.toggle('is-ok', stateKind === 'ok');
    el.classList.toggle('is-error', stateKind === 'error');
    el.style.setProperty('--va-progress-value', `${Math.max(0, Math.min(100, pct))}%`);
  }

  function setStage(n, badgeText, badgeKind, barPct, barKind, left, right) {
    setBadge(`ff-s${n}-badge`, badgeText, badgeKind);
    setBar(`ff-s${n}-progress`, barPct, barKind);
    setText(`ff-s${n}-left`, left);
    setText(`ff-s${n}-right`, right || '');
  }

  function setFfGlobalUi(dotKind, badgeText, badgeKind, label, headline) {
    $('side-ff-dot').className = `va-dot va-dot--${dotKind}`;
    $('status-ff-dot').className = `va-dot va-dot--${dotKind}`;
    $('ff-head-dot').className = `va-dot va-dot--${dotKind}`;
    setBadge('side-ff-badge', badgeText, badgeKind);
    setText('side-ff-sub', '独立 Full Static · 界面状态示意');
    setText('status-ff-label', label);
    setText('ff-headline', headline);
  }

  function stopFfTimer() {
    if (ff.timer) clearInterval(ff.timer);
    ff.timer = null;
    ff.running = false;
    $('ff-btn-cancel').disabled = true;
  }

  function renderFfScenario(name) {
    stopFfTimer();
    ff.scenario = name;
    document.querySelectorAll('[data-ffs]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.ffs === name ? 'true' : 'false'));

    if (name === 'ready') {
      setStage(1, '已完成', 'ok', 100, 'ok', '下载完成（示意文件大小）', '154.6 MB / 154.6 MB');
      setStage(2, '已通过', 'ok', 100, 'ok', 'SHA256 与官方发布页校验信息一致（示意）', 'SHA256 OK');
      setStage(3, '已完成', 'ok', 100, 'ok', '安全解压完成 · 未检测到越界路径', '100%');
      setStage(4, '已通过', 'ok', 100, 'ok', 'ffmpeg.exe / ffprobe.exe 存在 · 版本与基本功能测试通过', '2 项验证通过');
      setFfGlobalUi('ok', '就绪', 'ok', 'FFmpeg 环境：就绪（示意）', '独立运行环境已就绪（示意状态）');
      setText('ff-version-line', '示意版本标签：gyan.dev release-full · 正式版动态解析自官方页面并写入 version.json');
      $('ff-btn-action').textContent = '检查更新';
      $('ff-btn-action').disabled = false;
      $('ff-btn-cancel').disabled = true;
    } else if (name === 'missing') {
      setStage(1, '未开始', '', 0, '', '准备从可信发布源下载 Release Full Static', '—');
      setStage(2, '未开始', '', 0, '', '下载完成后自动核对 SHA256', '—');
      setStage(3, '未开始', '', 0, '', 'SHA256 校验通过后才会解锁解压', '锁定');
      setStage(4, '未开始', '', 0, '', '解压后执行版本与基本功能自检', '锁定');
      setFfGlobalUi('caution', '未安装', 'caution', 'FFmpeg 环境：未安装（示意）', '尚未安装独立 FFmpeg 运行环境');
      setText('ff-version-line', '当前版本：—（未安装） · 不读取也不修改系统已有 FFmpeg');
      $('ff-btn-action').textContent = '立即下载';
      $('ff-btn-action').disabled = false;
      $('ff-btn-cancel').disabled = true;
    } else if (name === 'verify-fail') {
      setStage(1, '已完成', 'ok', 100, 'ok', '下载已结束（临时缓存文件已保留供核查）', '154.6 MB');
      setStage(2, '校验失败', 'alert', 100, 'error', '计算所得 SHA256 与可信来源不一致', 'MISMATCH');
      setStage(3, '已锁定', 'alert', 0, '', 'SHA256 未通过：禁止解压任何文件', '禁止执行');
      setStage(4, '未执行', '', 0, '', '未运行任何下载的二进制，保护系统安全', '0 次执行');
      setFfGlobalUi('alert', '校验失败', 'alert', 'FFmpeg：SHA256 校验失败', 'SHA256 校验失败 — 已阻止解压与运行');
      setText('ff-version-line', '安全策略已生效：损坏或被篡改的构建绝不会进入可执行目录。');
      $('ff-btn-action').textContent = '删除并重试下载';
      $('ff-btn-action').disabled = false;
      $('ff-btn-cancel').disabled = true;
    } else if (name === 'downloading') {
      startFfSequence(42.0);
    }
  }

  function startFfSequence(startPct) {
    stopFfTimer();
    ff.running = true;
    ff.phase = 'download';
    ff.elapsed = 0;
    ff.lastTs = performance.now();
    ff.downloadStartPct = startPct || 0;
    $('ff-btn-cancel').disabled = false;
    $('ff-btn-action').disabled = true;
    $('ff-btn-action').textContent = '任务进行中…';
    // Reset all downstream stages to neutral waiting so no prior error badge/color leaks in.
    setStage(2, '未开始', '', 0, '', '下载完成后自动核对官方 SHA256', '待校验');
    setStage(3, '未解锁', '', 0, '', 'SHA256 通过前保持锁定，不执行解压', '锁定中');
    setStage(4, '未开始', '', 0, '', '检查 ffmpeg.exe / ffprobe.exe 与基本功能', '未执行');
    $('ff-version-line').textContent = '下载任务在后台异步运行：可关闭本弹窗继续使用分析功能，进度在状态栏同步。';
    setFfGlobalUi('info', '下载中', 'info', 'FFmpeg：下载中（示意）', '正在下载 FFmpeg Release Full Static（后台任务演示）');
    ff.timer = setInterval(tickFfSequence, 80);
  }

  function tickFfSequence() {
    const now = performance.now();
    const dt = now - ff.lastTs;
    ff.lastTs = now;
    ff.elapsed += dt;

    if (ff.phase === 'download') {
      const frac = Math.min(1, ff.elapsed / 4600);
      const pct = ff.downloadStartPct + (100 - ff.downloadStartPct) * frac;
      const totalMb = 154.6;
      const doneMb = (totalMb * pct) / 100;
      setStage(1, '下载中', 'info', pct, '', `已下载 ${doneMb.toFixed(1)} MB / ${totalMb} MB`, `${pct.toFixed(1)}% · 18.4 MB/s（示意速度）`);
      setStage(2, '等待中', '', 0, '', '下载完成后自动核对官方 SHA256', '待校验');
      setText('status-ff-label', `FFmpeg：下载 ${pct.toFixed(0)}%（示意）`);
      if (frac >= 1) {
        ff.phase = 'sha256';
        ff.elapsed = 0;
      }
    } else if (ff.phase === 'sha256') {
      const frac = Math.min(1, ff.elapsed / 1000);
      setStage(1, '已完成', 'ok', 100, 'ok', '下载完成（临时文件尚未执行）', '154.6 MB / 154.6 MB');
      setStage(2, '校验中', 'info', frac * 100, 'indeterminate', '正在计算 SHA256 并与官方校验值比对…', `${Math.round(frac * 100)}%`);
      setFfGlobalUi('info', '校验中', 'info', 'FFmpeg：SHA256 校验中', '正在执行 SHA256 完整性校验');
      if (frac >= 1) {
        ff.phase = 'extract';
        ff.elapsed = 0;
        setBadge('ff-s2-badge', '已通过', 'ok');
        setBar('ff-s2-progress', 100, 'ok');
        setText('ff-s2-right', 'SHA256 OK');
      }
    } else if (ff.phase === 'extract') {
      const frac = Math.min(1, ff.elapsed / 1800);
      setStage(2, '已通过', 'ok', 100, 'ok', 'SHA256 校验通过，允许进入解压阶段', 'SHA256 OK');
      setStage(3, '解压中', 'info', frac * 100, '', '安全解压至独立数据目录 · 拒绝路径穿越', `${Math.round(frac * 100)}%`);
      setFfGlobalUi('info', '解压中', 'info', 'FFmpeg：安全解压中', '正在安全解压并检查路径边界');
      if (frac >= 1) {
        ff.phase = 'verify';
        ff.elapsed = 0;
      }
    } else if (ff.phase === 'verify') {
      const frac = Math.min(1, ff.elapsed / 1100);
      setStage(3, '已完成', 'ok', 100, 'ok', '解压完成 · 仅写入软件自有 FFmpeg 目录', '100%');
      setStage(4, '验证中', 'info', frac * 100, '', frac < 0.5 ? '检查 ffmpeg.exe / ffprobe.exe 存在性…' : '执行 -version 与基本功能探测…', `${Math.round(frac * 100)}%`);
      setFfGlobalUi('info', '验证中', 'info', 'FFmpeg：功能验证中', '正在验证二进制与基本功能');
      if (frac >= 1) {
        stopFfTimer();
        renderFfScenario('ready');
        toast('FFmpeg 独立环境演示流程完成（未下载、未写磁盘）');
      }
    }
  }

  function cancelFfTask() {
    if (!ff.running) return;
    const stageName = { download: '下载', sha256: 'SHA256 校验', extract: '解压', verify: '二进制验证' }[ff.phase] || '任务';
    stopFfTimer();
    setFfGlobalUi('caution', '已取消', 'caution', 'FFmpeg：任务已取消', `已取消（停留在 ${stageName} 阶段）`);
    $('ff-version-line').textContent = '取消已生效：未完成的阶段不会继续执行；可点击重试重新开始。';
    $('ff-btn-action').disabled = false;
    $('ff-btn-action').textContent = '重新尝试';
    toast(`已取消 FFmpeg ${stageName} 阶段任务`);
  }

  /* Menu definitions and event bindings */
  function openModal(id) {
    menu.close();
    modals.open(id);
  }

  function toggleChartTheme() {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
  }

  const menu = new MenuBar($('menu-root'), $('menu-popup'), [
    {
      label: '文件',
      items: [
        { label: '打开视频…', shortcut: 'Ctrl+O', action: () => openModal('modal-open') },
        { label: '重新加载并分析', shortcut: 'F5', action: () => startTaskSimulation() },
        { label: '导出当前 CSV 数据…', shortcut: 'Ctrl+E', action: () => state.mode === 'sample' ? buildCsvText() : toast('当前真实文件未分析，无码率数据可导出') },
        { sep: true },
        { label: '重新载入示意样本', action: () => loadSample(state.profileId) },
      ],
    },
    {
      label: '视图',
      items: [
        { label: '切换深色 / 浅色主题', shortcut: 'Ctrl+Shift+D', action: toggleChartTheme },
        { label: '折叠 / 展开右侧详情栏', shortcut: 'Ctrl+I', action: () => document.body.classList.toggle('inspector-collapsed') },
        { sep: true },
        { label: '显示关键帧刻度', shortcut: 'K', checked: state.showKeyframes, action: () => { state.showKeyframes = !state.showKeyframes; chart.showKeyframes = state.showKeyframes; if (state.bucketSec > 0.5) { state.bucketSec = 0.5; $('sel-bucket').value = '0.5'; reaggregateAndRender(false); } chart.applySeries(); toast(`关键帧刻度已${state.showKeyframes ? '开启' : '关闭'}`); } },
        { label: '平底淡色面积填充（无渐变）', checked: state.showFill, action: () => { state.showFill = !state.showFill; chart.showFill = state.showFill; chart.applySeries(); } },
        { label: '对数纵轴（大动态范围）', checked: state.logScale, action: () => { state.logScale = !state.logScale; chart.logScale = state.logScale; chart.applyLayout(); reaggregateAndRender(false); } },
      ],
    },
    {
      label: '分析',
      items: [
        { label: '跳到全片最大峰值', shortcut: 'P', action: () => jumpPeakCommand('max') },
        { label: '上一个显著峰值', shortcut: '[', action: () => jumpPeakCommand('prev') },
        { label: '下一个显著峰值', shortcut: ']', action: () => jumpPeakCommand('next') },
        { sep: true },
        { label: '复位全片视图', shortcut: 'R', action: () => chart.resetZoom() },
        { label: '峰值定位面板', action: () => selectInspectorTab('peaks') },
      ],
    },
    {
      label: '工具',
      items: [
        { label: 'FFmpeg 独立环境管理…', action: () => openModal('modal-ffmpeg') },
        { label: '演示异步分析进度（可取消）', action: startTaskSimulation },
        { sep: true },
        { label: '安装程序视觉预览…', action: () => { window.location.href = './install.html'; } },
        { label: '更新与修复界面预览…', action: () => { window.location.href = './update.html'; } },
        { label: '卸载程序视觉预览…', action: () => { window.location.href = './uninstall.html'; } },
      ],
    },
    {
      label: '帮助',
      items: [
        { label: 'Design Tokens 与组件样张…', action: () => { window.location.href = './tokens.html'; } },
        { label: '键盘与鼠标操作一览', shortcut: 'Ctrl+/', action: () => openModal('modal-shortcuts') },
        { sep: true },
        { label: '设计来源与第三方组件', action: () => openModal('modal-about') },
      ],
    },
  ]);

  function bindEvents() {
    $('btn-theme').addEventListener('click', toggleChartTheme);
    $('btn-open').addEventListener('click', () => openModal('modal-open'));
    $('btn-side-open').addEventListener('click', () => openModal('modal-open'));
    $('btn-empty-open').addEventListener('click', () => openModal('modal-open'));
    $('btn-back-sample').addEventListener('click', () => loadSample(state.profileId));
    $('btn-reload').addEventListener('click', startTaskSimulation);
    $('btn-cancel-task').addEventListener('click', () => stopTaskSimulation(true));

    $('btn-zoom-in').addEventListener('click', () => chart.zoomFactor(0.6));
    $('btn-zoom-out').addEventListener('click', () => chart.zoomFactor(1 / 0.6));
    $('btn-reset-zoom').addEventListener('click', () => chart.resetZoom());

    document.querySelectorAll('#seg-basis [data-basis]').forEach((b) => b.addEventListener('click', () => {
      state.basis = b.dataset.basis;
      if (state.mode === 'sample') reaggregateAndRender(false);
    }));

    $('sel-bucket').addEventListener('change', (e) => {
      state.bucketSec = Number(e.target.value);
      if (state.mode === 'sample') reaggregateAndRender(false);
    });
    $('sel-stat').addEventListener('change', (e) => {
      state.statMetric = e.target.value;
      chart.setStatMetric(state.statMetric);
      chart.applySeries();
      updateStatsUI();
      renderPeakList();
    });

    for (const key of ['video', 'audio', 'total']) {
      $(`toggle-${key}`).addEventListener('click', () => toggleSeries(key));
    }

    document.querySelectorAll('.side-nav-item').forEach((b) => b.addEventListener('click', () => selectNavView(b.dataset.view)));
    document.querySelectorAll('[data-itab]').forEach((b) => b.addEventListener('click', () => selectInspectorTab(b.dataset.itab)));
    document.querySelectorAll('[data-pmode]').forEach((b) => b.addEventListener('click', () => {
      state.peakMode = b.dataset.pmode;
      document.querySelectorAll('[data-pmode]').forEach((x) => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
      renderPeakList();
    }));

    const clearSelection = () => chart.setSelection(null, true);
    $('btn-clear-selection').addEventListener('click', clearSelection);
    $('btn-inspect-clear').addEventListener('click', clearSelection);
    $('stat-cell-peak').addEventListener('click', () => {
      if (state.mode === 'sample') jumpPeakCommand('max');
    });
    $('btn-export').addEventListener('click', () => state.mode === 'sample' ? buildCsvText() : toast('当前真实文件尚未分析，不能导出码率曲线'));
    $('btn-inspect-export').addEventListener('click', () => state.mode === 'sample' ? buildCsvText() : toast('当前真实文件尚未分析，不能导出码率曲线'));
    $('btn-copy-csv').addEventListener('click', copyCsv);

    const openFfModal = () => openModal('modal-ffmpeg');
    $('btn-side-ffmpeg').addEventListener('click', openFfModal);
    $('btn-status-ffmpeg').addEventListener('click', openFfModal);
    document.querySelectorAll('[data-ffs]').forEach((b) => b.addEventListener('click', () => renderFfScenario(b.dataset.ffs)));
    $('ff-btn-cancel').addEventListener('click', cancelFfTask);
    $('ff-btn-action').addEventListener('click', () => {
      if (ff.running) return;
      if (ff.scenario === 'ready') {
        toast('正在检查官方 Full Static 构建版本…（演示：未发起网络请求）');
        setTimeout(() => toast('演示结果：当前构建即示意最新版本，可手动重新验证'), 600);
      } else {
        renderFfScenario('downloading');
      }
    });

    $('btn-pick-native').addEventListener('click', () => $('input-file').click());
    $('input-file').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      handleRealFile(f);
      e.target.value = '';
    });

    const pickList = $('sample-pick-list');
    D.PROFILES.forEach((p) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sample-pick-btn';
      btn.innerHTML = `<span><span class="va-mono">${p.name}</span><br><span class="va-subtle" style="font-size:11px">${p.codec} · ${p.resolution} · 示意模型</span></span>${I('chevron-right', 14)}`;
      btn.addEventListener('click', () => {
        modals.close('modal-open');
        loadSample(p.id);
      });
      pickList.appendChild(btn);
    });

    $('btn-clear-recent').addEventListener('click', () => {
      if (state.recentIds.length) {
        state.recentIds = [];
        $('btn-clear-recent').textContent = '恢复示例';
      } else {
        state.recentIds = D.PROFILES.map((p) => p.id);
        $('btn-clear-recent').textContent = '清空';
      }
      renderRecent();
    });

    // Global file drag-and-drop (real File API metadata only).
    let dragDepth = 0;
    const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
    window.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth += 1;
      $('drop-overlay').hidden = false;
    });
    window.addEventListener('dragover', (e) => {
      if (hasFiles(e)) e.preventDefault();
    });
    window.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) $('drop-overlay').hidden = true;
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      $('drop-overlay').hidden = true;
      const files = e.dataTransfer && e.dataTransfer.files;
      if (!files || !files.length) return;
      if (files.length > 1) toast(`检测到 ${files.length} 个文件：预览仅展示第一个的基础属性，正式版将串行排队分析`);
      handleRealFile(files[0]);
    });

    // Preview window controls.
    $('win-min').addEventListener('click', () => toast('原生最小化由 Tauri 系统标题栏处理，预览不隐藏浏览器窗口'));
    $('win-max').addEventListener('click', () => {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => toast('浏览器拒绝了全屏请求'));
    });
    $('win-close').addEventListener('click', () => toast('原生关闭行为由 Tauri 窗口处理；本设计预览保持打开'));

    // Keyboard shortcuts.
    window.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) || '';
      const inField = tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
      if (e.code === 'Space' && !inField && !e.ctrlKey && !e.altKey) {
        chart.spacePressed = true;
        document.body.classList.add('space-pan');
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        openModal('modal-open');
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        startTaskSimulation();
        return;
      }
      if (e.key === 'F5') {
        e.preventDefault();
        startTaskSimulation();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        if (state.mode === 'sample') buildCsvText();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        document.body.classList.toggle('inspector-collapsed');
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && e.shiftKey) {
        e.preventDefault();
        toggleChartTheme();
        return;
      }
      if (e.key === 'Escape') {
        if (modals.getOpen()) return; // ModalManager handles Escape.
        if (menu.isOpen) { menu.close(); return; }
        if (chart.selection) clearSelection();
        return;
      }
      if (inField || e.ctrlKey || e.altKey || e.metaKey || modals.getOpen() || menu.isOpen) return;
      const k = e.key.toLowerCase();
      if (k === 'v') toggleSeries('video');
      else if (k === 'a') toggleSeries('audio');
      else if (k === 't') toggleSeries('total');
      else if (k === 'r') chart.resetZoom();
      else if (k === 'p') jumpPeakCommand('max');
      else if (e.key === ']') jumpPeakCommand('next');
      else if (e.key === '[') jumpPeakCommand('prev');
      else if (e.key === '+' || e.key === '=') chart.zoomFactor(0.65);
      else if (e.key === '-') chart.zoomFactor(1 / 0.65);
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (state.mode !== 'sample' || !state.buckets.length) return;
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const next = state.probeIndex < 0
          ? Math.floor(state.buckets.length / 2)
          : Math.max(0, Math.min(state.buckets.length - 1, state.probeIndex + (e.key === 'ArrowRight' ? step : -step)));
        updateProbe(state.buckets[next]);
        const b = state.buckets[next];
        const vs = chart.getVisibleTimes();
        if (b.start < vs.start || b.start > vs.end) chart.setZoomSeconds(Math.max(0, b.start - 10), Math.min(chart.duration, b.end + 10));
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        chart.spacePressed = false;
        document.body.classList.remove('space-pan');
      }
    });
    window.addEventListener('blur', () => {
      chart.spacePressed = false;
      document.body.classList.remove('space-pan');
    });
  }

  function updateBasisButtons() {
    document.querySelectorAll('#seg-basis [data-basis]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.basis === state.basis ? 'true' : 'false'));
  }

  // Boot.
  mountIcons();
  applyTheme(state.theme);
  bindEvents();
  loadSample('sample-hevc-hdr', false);

  if (params.get('itab')) selectInspectorTab(params.get('itab'));
  if (params.get('view')) selectNavView(params.get('view'));
  if (params.get('inspector') === 'collapsed') document.body.classList.add('inspector-collapsed');

  // Expose read-only handles for automated preview verification (no production code depends on this).
  window.__VA_PREVIEW__ = { state, chart, loadSample, handleRealFile, renderFfScenario, cancelFfTask, startTaskSimulation, stopTaskSimulation, selectInspectorTab, modals };
})();
