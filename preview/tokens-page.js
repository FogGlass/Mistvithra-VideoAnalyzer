/* Renders live Token specimen directly from generated token bundle. */
(function () {
  const B = window.VA_DESIGN_TOKENS;
  const I = window.VAIcons.icon;
  const $ = (id) => document.getElementById(id);

  $('back-link').innerHTML = `${I('chevron-left', 14)}<span>返回首屏预览</span>`;

  function hexToRgb(hex) {
    const h = hex.replace('#', '');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  function lum(hex) {
    const l = hexToRgb(hex).map((c) => {
      const s = c / 255;
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2];
  }
  function cr(a, b) {
    const l1 = lum(a);
    const l2 = lum(b);
    return ((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2);
  }

  function renderTheme() {
    const themeName = document.documentElement.getAttribute('data-theme');
    const c = B.themes[themeName].color;
    setActiveSeg();
    $('palette-theme-note').textContent = themeName === 'dark' ? '当前：深色（主应用默认优先）' : '当前：浅色（同一键树与层级规则）';

    const keys = [
      'bg-canvas', 'bg-surface', 'bg-panel', 'bg-well',
      'text-primary', 'text-secondary', 'text-tertiary', 'text-disabled',
      'accent', 'accent-text', 'border-input', 'border-hairline',
      'state-ok', 'state-caution', 'state-alert', 'state-info',
    ];
    const names = {
      'bg-canvas': '主画布背景', 'bg-surface': '侧栏/面板表面', 'bg-panel': '抬升浮层背景', 'bg-well': '凹槽/轨道背景',
      'text-primary': '主文字 Ink', 'text-secondary': '次级文字', 'text-tertiary': '三级文字（已修正）', 'text-disabled': '仅禁用态',
      'accent': '选中强调色', 'accent-text': '强调文字', 'border-input': '输入框边界', 'border-hairline': '细分隔线',
      'state-ok': '成功 / 就绪', 'state-caution': '警告 / 峰值', 'state-alert': '错误 / 失败', 'state-info': '信息提示',
    };
    $('swatch-grid').innerHTML = keys.map((k) => {
      const isText = k.startsWith('text-');
      const isBg = k.startsWith('bg-');
      const fg = isText ? c[k] : isBg ? c['text-primary'] : null;
      const ratio = isText ? cr(c[k], c['bg-canvas']) : isBg ? cr(c['text-secondary'], c[k]) : cr(c[k], c['bg-canvas']);
      const ratioLabel = k === 'border-hairline'
        ? '装饰分隔线（非唯一交互边界）'
        : k === 'text-disabled'
          ? '仅禁用态（豁免常规对比度）'
          : isText ? `对画布对比度 ${ratio}:1` : isBg ? `二级文字在上 ${ratio}:1` : `对画布对比度 ${ratio}:1`;
      return `<div class="swatch-tile">
        <div class="swatch-color" style="background:${c[k]}"></div>
        <div class="swatch-info"><div class="swatch-name">${names[k]}</div><div class="swatch-meta va-mono">${c[k]}</div><div class="swatch-meta">${ratioLabel}</div></div>
      </div>`;
    }).join('');

    $('hex-video').textContent = c['chart-video'];
    $('hex-audio').textContent = c['chart-audio'];
    $('hex-total').textContent = c['chart-total'];
    $('hex-peak').textContent = c['chart-peak'];

    $('chart-sample-bg').setAttribute('fill', c['bg-canvas']);
    $('hatch-line').setAttribute('stroke', c['chart-gap-border']);
    $('sel-rect').setAttribute('fill', c['chart-selection-fill']);
    const grid = $('grid-lines');
    grid.innerHTML = [45, 80, 115].map((y) => `<line x1="0" y1="${y}" x2="520" y2="${y}" stroke="${c['chart-grid']}" />`).join('');

    const pts = [];
    for (let i = 0; i <= 104; i += 1) {
      const t = i * 0.1;
      const x = i * 5;
      const bump = (t > 4.2 && t < 5.8) ? 48 * Math.sin((t - 4.2) * Math.PI / 1.6) : 0;
      const wave = 20 + 14 * Math.sin(t * 1.7) + bump + (i % 19 === 0 ? 26 : 0);
      const y = Math.max(22, 116 - wave * 1.4);
      pts.push(`${x.toFixed(0)},${t > 1.82 && t < 1.9 ? '' : ''}${y.toFixed(1)}`);
    }
    // Split polyline at the discontinuity to illustrate no-crossing-gap rule.
    const before = [];
    const after = [];
    for (let i = 0; i <= 104; i += 1) {
      const x = i * 5;
      const t = i * 0.1;
      const bump = (t > 4.2 && t < 5.8) ? 48 * Math.sin((t - 4.2) * Math.PI / 1.6) : 0;
      const wave = 20 + 14 * Math.sin(t * 1.7) + bump + (i % 19 === 0 ? 26 : 0);
      const y = Math.max(22, 116 - wave * 1.4);
      if (x < 358) before.push(`${x},${y.toFixed(1)}`);
      if (x > 396) after.push(`${x},${y.toFixed(1)}`);
    }
    $('demo-video-poly').setAttribute('points', '');
    $('demo-video-poly').outerHTML = `<g id="demo-video-poly"><polyline fill="none" stroke="${c['chart-video']}" stroke-width="2" points="${before.join(' ')}" /><polyline fill="none" stroke="${c['chart-video']}" stroke-width="2" points="${after.join(' ')}" /></g>`;
    const totalBefore = before.map((s) => {
      const [x, y] = s.split(',');
      return `${x},${(Number(y) - 2).toFixed(1)}`;
    }).join(' ');
    const totalAfter = after.map((s) => {
      const [x, y] = s.split(',');
      return `${x},${(Number(y) - 2).toFixed(1)}`;
    }).join(' ');
    $('demo-total-poly').setAttribute('stroke', c['chart-total']);
    $('demo-total-poly').setAttribute('stroke-width', '1.5');
    $('demo-total-poly').setAttribute('opacity', '0.85');
    $('demo-total-poly').outerHTML = `<g id="demo-total-poly"><polyline fill="none" stroke="${c['chart-total']}" stroke-width="1.5" points="${totalBefore}" /><polyline fill="none" stroke="${c['chart-total']}" stroke-width="1.5" points="${totalAfter}" /></g>`;
    const audioLine = $('demo-audio-line');
    audioLine.setAttribute('x2', '356');
    audioLine.setAttribute('stroke', c['chart-audio']);
    audioLine.setAttribute('stroke-width', '1.75');
  }

  function renderTypographyAndScale() {
    const sizes = B.shared.fontSize;
    const labels = [
      ['xs', '坐标刻度 · 状态栏 · 紧凑徽标', '11'],
      ['sm', '次级说明 · 包字节统计 · 快捷键提示', '12'],
      ['md', '默认界面正文 · 菜单 · 按钮 · 表格行（中文不拉宽字距）', '13'],
      ['lg', '分区标题与 Inspector 重点值', '14'],
      ['xl', '弹窗标题', '16'],
      ['2xl', '安装 / 卸载页面主标题', '20'],
      ['metric', '摘要统计带数值', '22'],
      ['metricLg', '较大摘要读数', '24'],
      ['heroMax', '单页最多一个主读数上限（不抢曲线面积）', '28'],
    ];
    $('type-scale').innerHTML = labels.map(([key, sample]) => `<div class="type-row">
      <span style="font-size:${sizes[key]};font-weight:${key === 'xl' || key === '2xl' ? '600' : '500'};line-height:1.2">${sample}</span>
      <span class="va-mono va-muted" style="font-size:${sizes[key]}">12.48 Mbps</span>
      <span class="type-meta">${sizes[key]} · ${key}</span>
    </div>`).join('');

    const spaces = Object.entries(B.shared.space).filter(([k]) => k !== 'px' && k !== '0');
    const radius = B.shared.radius;
    $('space-radius-wrap').innerHTML = `<div>${spaces.map(([k, v]) => `<div class="space-item"><span class="space-bar" style="width:${v}"></span><span class="va-mono">${k}</span><span class="va-muted">${v}</span></div>`).join('')}</div>
      <div>${Object.entries(radius).map(([k, v]) => `<div class="radius-item"><div class="radius-box" style="width:72px;border-radius:${v}"></div><span class="va-mono">${k}</span><span class="va-muted">${v}${k === 'full' ? '（仅状态点）' : ''}</span></div>`).join('')}</div>`;
  }

  function setActiveSeg() {
    const cur = document.documentElement.getAttribute('data-theme');
    document.querySelectorAll('#spec-theme-seg [data-theme-val]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.themeVal === cur ? 'true' : 'false'));
  }

  document.querySelectorAll('#spec-theme-seg [data-theme-val]').forEach((b) => b.addEventListener('click', () => {
    document.documentElement.setAttribute('data-theme', b.dataset.themeVal);
    renderTheme();
  }));

  $('btn-token-sync-demo').addEventListener('click', () => {
    const replacement = B.themes[document.documentElement.getAttribute('data-theme')].color['chart-audio'];
    document.documentElement.style.setProperty('--va-color-accent', replacement);
    document.documentElement.style.setProperty('--va-color-accent-border', replacement);
    document.documentElement.style.setProperty('--va-color-progress-fill', replacement);
    $('btn-token-sync-reset').disabled = false;
    $('token-sync-note').textContent = `已将根 --va-color-accent 临时改为 ${replacement}：左右两侧指示条与进度条同时变色。`;
  });
  $('btn-token-sync-reset').addEventListener('click', () => {
    document.documentElement.style.removeProperty('--va-color-accent');
    document.documentElement.style.removeProperty('--va-color-accent-border');
    document.documentElement.style.removeProperty('--va-color-progress-fill');
    $('btn-token-sync-reset').disabled = true;
    $('token-sync-note').textContent = '已恢复默认 Token。同步对象：主程序选中态 + 安装器步骤左条 + 进度填充';
  });

  renderTypographyAndScale();
  renderTheme();
})();
