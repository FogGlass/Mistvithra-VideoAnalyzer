/* Installation scene — UI-only simulation with independent software & FFmpeg progress bands. */
(function () {
  const S = window.VAInstShell;
  const { toast, escapeHtml, renderSteps, progressHtml, every, clearSceneTimers } = S;

  const STEPS = ['目录与选项', '安装与 FFmpeg', '完成安装'];
  const PHASES = ['初始化', '检查系统环境', '准备文件', '安装主程序', '创建快捷方式', '完成安装'];
  const DEFAULT_DIR = 'E:\\Workbuddy Projects\\.sandbox\\install-root\\VideoAnalyzer';

  const st = {
    step: 0,
    dir: DEFAULT_DIR,
    desktopShortcut: true,
    startShortcut: true,
    withFfmpeg: true,
    installPct: 0,
    ffmpegPct: 0,
    installDone: false,
    ffmpegDone: false,
    ffmpegCancelled: false,
    running: false,
    complete: false,
  };

  const $ = (id) => document.getElementById(id);
  const phasesHtml = (pct) => {
    const idx = pct >= 100 ? PHASES.length : Math.min(PHASES.length - 1, Math.floor((pct / 100) * PHASES.length));
    return `<div class="phase-grid">${PHASES.map((p, i) => {
      const cls = i < idx ? 'is-done' : i === idx ? 'is-current' : '';
      const mark = i < idx ? S.icon('check', 11) : `<span class="va-mono">${i + 1}</span>`;
      return `<div class="phase-item ${cls}">${mark}<span>${p}</span></div>`;
    }).join('')}</div>`;
  };

  function render() {
    S.modals.getOpen() && S.modals.close();
    clearSceneTimers();
    renderSteps($('inst-steps'), STEPS, st.step);

    if (st.step === 0) renderOptions();
    else if (st.step === 1) renderProgress();
    else renderDone();
  }

  function renderOptions() {
    setTextTitle('安装 Video Analyzer');
    $('inst-sidebar-foot').innerHTML = '每用户安装 · 免管理员<br>仅写所选安装目录<br>卸载项登记于 HKCU';
    $('inst-body').innerHTML = `
      <h1 class="inst-page-title">安装 Video Analyzer</h1>
      <p class="inst-page-desc">版本 0.1.0（预览构建） · Windows 11 x64 · 现代化视频码率、数据包与 GOP 分析工具。</p>

      <div class="va-field">
        <label class="va-field__label" for="install-dir-input">安装目录</label>
        <div class="path-row">
          <input class="va-input va-mono" id="install-dir-input" value="${escapeHtml(st.dir)}" />
          <button class="va-btn" type="button" id="btn-browse-dir">浏览…</button>
        </div>
      </div>

      <div class="disk-check">
        <div><span class="va-muted">目标磁盘可用空间：</span><span class="va-mono">412.6 GB</span> <span class="va-subtle">（E: 盘沙箱示意）</span></div>
        <span class="va-badge va-badge--ok">空间充足</span>
      </div>

      <div class="opt-list">
        <div class="opt-item"><label class="va-check"><input type="checkbox" id="opt-desktop" ${st.desktopShortcut ? 'checked' : ''} /><span>创建桌面快捷方式</span></label></div>
        <div class="opt-item"><label class="va-check"><input type="checkbox" id="opt-start" ${st.startShortcut ? 'checked' : ''} /><span>创建开始菜单快捷方式</span></label></div>
        <div class="opt-item">
          <label class="va-check"><input type="checkbox" id="opt-ffmpeg" ${st.withFfmpeg ? 'checked' : ''} /><span>安装后下载独立 FFmpeg 运行环境（Release Full Static）</span></label>
          <span class="opt-sub">独立于主程序进度显示；不修改系统 PATH，不修改电脑上已有的 FFmpeg。</span>
        </div>
      </div>
      <p class="source-note">来源约束：ffmpeg.org/download.html → gyan.dev/builds/（Release Full Static）。下载地址、版本与 SHA256 均在运行时从可信发布页核实，不写死在程序中。</p>
    `;

    $('install-dir-input').addEventListener('input', (e) => { st.dir = e.target.value; });
    $('opt-desktop').addEventListener('change', (e) => { st.desktopShortcut = e.target.checked; });
    $('opt-start').addEventListener('change', (e) => { st.startShortcut = e.target.checked; });
    $('opt-ffmpeg').addEventListener('change', (e) => { st.withFfmpeg = e.target.checked; });
    $('btn-browse-dir').addEventListener('click', () => toast('正式版调用 Windows 原生目录选择对话框（IFileOpenDialog）；预览不写系统路径'));

    $('inst-footer').innerHTML = `
      <div class="inst-footer-left"><span class="va-subtle" style="font-size:11px">所需空间：主程序约 86 MB${st.withFfmpeg ? ' + FFmpeg 约 230 MB' : ''}</span></div>
      <div class="inst-footer-right">
        <button class="va-btn" type="button" id="btn-cancel-setup">取消</button>
        <button class="va-btn va-btn-primary" type="button" id="btn-start-setup">开始安装</button>
      </div>`;
    $('btn-cancel-setup').addEventListener('click', () => toast('预览模式：已触发取消回调（未写任何文件）'));
    $('btn-start-setup').addEventListener('click', () => {
      if (!st.dir.trim()) {
        toast('请填写有效的安装目录');
        return;
      }
      st.step = 1;
      st.installPct = 0;
      st.ffmpegPct = 0;
      st.installDone = false;
      st.ffmpegDone = !st.withFfmpeg;
      st.ffmpegCancelled = false;
      st.running = true;
      st.complete = false;
      render();
      // FFmpeg cancel button lives outside the per-tick updated nodes.
      const band = document.getElementById('inst-body').querySelectorAll('.progress-band')[1];
      if (band) {
        const row = document.createElement('div');
        row.style.marginTop = '8px';
        row.style.textAlign = 'right';
        row.innerHTML = '<button class="va-btn va-btn-sm" type="button" id="btn-cancel-ff-only">仅取消 FFmpeg 下载</button>';
        band.appendChild(row);
        row.querySelector('button').addEventListener('click', () => {
          st.ffmpegCancelled = true;
          st.ffmpegDone = true;
          row.remove();
          updateProgressDomInPlace();
        });
      }
      startLiveInstall(false);
    });
  }

  function ffmpegStageInfo() {
    if (!st.withFfmpeg) return { badge: '<span class="va-badge">已跳过</span>', text: '用户选择稍后在应用内 FFmpeg 管理中下载', right: '—' };
    if (st.ffmpegCancelled) return { badge: '<span class="va-badge va-badge--caution">已取消</span>', text: 'FFmpeg 下载已取消 · 主程序不受影响', right: `${st.ffmpegPct.toFixed(1)}%` };
    if (st.ffmpegPct < 68) {
      const mb = (154.6 * st.ffmpegPct) / 100;
      return { badge: '<span class="va-badge va-badge--info">下载中</span>', text: `已下载 ${mb.toFixed(1)} MB / 154.6 MB · 18.4 MB/s（示意速度）`, right: `SHA256：未开始` };
    }
    if (st.ffmpegPct < 82) {
      return { badge: '<span class="va-badge va-badge--info">SHA256 校验中</span>', text: '正在与官方发布页提供的哈希比对', right: `SHA256：计算中` };
    }
    if (st.ffmpegPct < 100) {
      return { badge: '<span class="va-badge va-badge--ok">SHA256 通过</span>', text: '安全解压与二进制验证中（防路径穿越检查已启用）', right: '解压与自检' };
    }
    return { badge: '<span class="va-badge va-badge--ok">就绪</span>', text: 'ffmpeg.exe / ffprobe.exe 存在 · 版本与基本功能测试通过', right: '已记录 version.json' };
  }

  function renderProgress(snapshotKind) {
    setTextTitle('正在安装 Video Analyzer');
    $('inst-sidebar-foot').innerHTML = '软件与 FFmpeg 独立进度<br>关闭提示不中断后台';

    if (snapshotKind === 'ffmpeg-fail') {
      $('inst-sidebar-foot').innerHTML = '主程序已安装完成<br>FFmpeg 任务可单独重试';
      $('inst-body').innerHTML = `
        <h1 class="inst-page-title">主程序已安装，FFmpeg 下载需重试</h1>
        <p class="inst-page-desc">两条进度互不掩盖：软件本体可独立完成，FFmpeg 失败不会伪装成安装成功。</p>
        <div class="progress-band">
          <div class="band-head"><div class="band-title"><span class="band-marker"></span>软件安装</div><span class="band-pct">100%</span></div>
          ${progressHtml(100)}
          ${phasesHtml(100)}
        </div>
        <div class="progress-band">
          <div class="band-head"><div class="band-title"><span class="band-marker band-marker--ffmpeg"></span>FFmpeg 独立运行环境</div><span class="va-badge va-badge--alert">SHA256 校验失败</span></div>
          ${progressHtml(68.4, false, 'error')}
          <div class="band-meta"><span>下载已完成 · 计算哈希与官方值不符</span><code>SHA256：MISMATCH</code></div>
          <div class="inline-error">安全策略已拦截：损坏或未验证的包绝不会被解压，也不会执行其中的任何程序。</div>
          <div style="margin-top:10px;display:flex;gap:8px;justify-content:flex-end"><button class="va-btn" type="button" id="btn-ff-later">稍后在应用内处理</button><button class="va-btn va-btn-primary" type="button" id="btn-ff-retry">删除缓存并重新下载</button></div>
        </div>`;
      $('btn-ff-later').addEventListener('click', () => { st.complete = true; st.ffmpegDone = false; st.ffmpegCancelled = true; st.step = 2; render(); });
      $('btn-ff-retry').addEventListener('click', () => {
        st.withFfmpeg = true;
        st.step = 1;
        st.installDone = true;
        st.installPct = 100;
        st.ffmpegPct = 0;
        st.ffmpegDone = false;
        st.ffmpegCancelled = false;
        render();
        updateProgressDomInPlace();
        startLiveInstall(true);
      });
      renderFailFooter();
      return;
    }

    const ff = st.withFfmpeg ? ffmpegStageInfo() : { badge: '<span class="va-badge">已跳过</span>', text: '已跳过 FFmpeg 下载，可在应用内“工具 → FFmpeg 独立环境管理”随时下载', right: '—' };
    $('inst-body').innerHTML = `
      <h1 class="inst-page-title" id="live-main-title">${st.installDone && st.ffmpegDone ? '安装已完成' : '正在安装 Video Analyzer'}</h1>
      <p class="inst-page-desc">下方两条进度带物理分开：软件安装进度与 FFmpeg 下载/校验/解压进度不会混成一个数字。</p>
      <div class="progress-band">
        <div class="band-head"><div class="band-title"><span class="band-marker"></span>软件安装进度</div><span class="band-pct" id="live-install-pct">${st.installPct.toFixed(0)}%</span></div>
        <div id="live-install-bar">${progressHtml(st.installPct)}</div>
        <div id="live-install-phases">${phasesHtml(st.installPct)}</div>
      </div>
      <div class="progress-band">
        <div class="band-head"><div class="band-title"><span class="band-marker band-marker--ffmpeg"></span>FFmpeg 独立环境</div><span id="live-ff-badge">${ff.badge}</span></div>
        <div id="live-ff-bar">${progressHtml(st.ffmpegPct)}</div>
        <div class="band-meta"><span id="live-ff-text">${ff.text}</span><code id="live-ff-right">${ff.right}</code></div>
      </div>`;

    st.footerReadyState = null;
    renderProgressFooter();
  }

  function renderProgressFooter() {
    const canFinish = st.installDone && (st.ffmpegDone || !st.withFfmpeg);
    if (st.footerReadyState === canFinish && document.getElementById('btn-finish-main')) return;
    st.footerReadyState = canFinish;
    $('inst-footer').innerHTML = `
      <div class="inst-footer-left"><button class="va-btn va-btn-sm" type="button" id="btn-cancel-main-install" ${st.installDone ? 'disabled' : ''}>取消软件安装</button></div>
      <div class="inst-footer-right">
        <button class="va-btn" type="button" id="btn-skip-to-done" ${canFinish ? '' : 'disabled'}>进入完成页</button>
        <button class="va-btn va-btn-primary" type="button" id="btn-finish-main" ${canFinish ? '' : 'disabled'}>完成安装</button>
      </div>`;
    const cancelBtn = $('btn-cancel-main-install');
    if (cancelBtn) cancelBtn.addEventListener('click', () => {
      st.running = false;
      toast('预览：已发送取消安装信号（正式版将回滚已写入的临时文件）');
    });
    $('btn-skip-to-done').addEventListener('click', () => { st.step = 2; st.complete = true; render(); });
    $('btn-finish-main').addEventListener('click', () => {
      toast('预览模式：不会启动任何外部程序。安装器窗口将安全退出。');
    });
  }

  function renderFailFooter() {
    $('inst-footer').innerHTML = `
      <div class="inst-footer-left"><span class="va-subtle" style="font-size:11px">主程序已完成安装 · 未执行未验证文件</span></div>
      <div class="inst-footer-right"><button class="va-btn va-btn-primary" type="button" id="btn-fail-finish-main">完成主程序安装</button></div>`;
    $('btn-fail-finish-main').addEventListener('click', () => { st.complete = true; st.step = 2; render(); });
  }

  function startLiveInstall(ffmpegOnly) {
    clearSceneTimers();
    st.running = true;
    st.installPct = ffmpegOnly ? 100 : 0;
    st.ffmpegPct = 0;
    every(140, () => {
      if (!ffmpegOnly && st.installPct < 100) {
        st.installPct = Math.min(100, st.installPct + 4.5);
        if (st.installPct >= 100) st.installDone = true;
      }
      if (st.withFfmpeg && st.ffmpegPct < 100 && !st.ffmpegCancelled) {
        st.ffmpegPct = Math.min(100, st.ffmpegPct + 2.4);
        if (st.ffmpegPct >= 100) st.ffmpegDone = true;
      }
      updateProgressDomInPlace();
      if (st.installPct >= 100 && (st.ffmpegPct >= 100 || st.ffmpegCancelled)) {
        clearSceneTimers();
        st.running = false;
      }
    });
  }

  function updateProgressDomInPlace() {
    const pctEl = document.getElementById('live-install-pct');
    if (!pctEl) { renderProgress(); return; }
    pctEl.textContent = `${st.installPct.toFixed(0)}%`;
    const ib = document.querySelector('#live-install-bar .band-bar-fill');
    if (ib) ib.style.setProperty('--va-band-pct', `${st.installPct}%`);
    document.getElementById('live-install-phases').innerHTML = phasesHtml(st.installPct);

    const ff = st.withFfmpeg ? ffmpegStageInfo() : { badge: '<span class="va-badge">已跳过</span>', text: '已跳过 FFmpeg 下载，可在应用内随时下载', right: '—' };
    document.getElementById('live-ff-badge').innerHTML = ff.badge;
    const fb = document.querySelector('#live-ff-bar .band-bar-fill');
    if (fb) fb.style.setProperty('--va-band-pct', `${st.ffmpegPct}%`);
    document.getElementById('live-ff-text').textContent = ff.text;
    document.getElementById('live-ff-right').textContent = ff.right;
    setTextTitleSafe(st.installDone && (st.ffmpegDone || !st.withFfmpeg) ? '安装已完成' : '正在安装 Video Analyzer');
    document.getElementById('live-main-title').textContent = document.getElementById('title-text').textContent;
    renderProgressFooter();
  }

  function setTextTitleSafe(t) {
    document.getElementById('title-text').textContent = t;
  }

  function renderDone() {
    setTextTitle('Video Analyzer 安装完成');
    const shortcuts = [st.desktopShortcut ? '桌面' : null, st.startShortcut ? '开始菜单' : null].filter(Boolean).join('、') || '未创建快捷方式';
    $('inst-body').innerHTML = `
      <h1 class="inst-page-title">安装完成</h1>
      <p class="inst-page-desc">Video Analyzer 已安装到指定目录。安装程序与卸载程序将在后续更新中继续沿用此视觉规范。</p>
      <div class="done-hero">
        <div class="done-icon">${S.icon('check', 22)}</div>
        <div><div style="font-size:15px;font-weight:600">Video Analyzer 0.1.0 已就绪</div><div class="va-subtle" style="font-size:12px;margin-top:4px">用户配置与分析记录目录独立于程序文件，更新不会覆盖。</div></div>
      </div>
      <div class="ledger-row"><span class="lk">安装位置</span><span class="lv va-mono">${escapeHtml(st.dir)}</span></div>
      <div class="ledger-row"><span class="lk">快捷方式</span><span class="lv">${shortcuts}</span></div>
      <div class="ledger-row"><span class="lk">FFmpeg 环境</span><span class="lv">${st.ffmpegDone && !st.ffmpegCancelled && st.withFfmpeg ? '已下载并验证通过（示意状态）' : '未安装 / 已跳过（可在应用内下载）'}</span></div>
      <label class="va-check" style="margin-top:18px"><input type="checkbox" checked /><span>完成后启动 Video Analyzer</span></label>
    `;
    $('inst-sidebar-foot').innerHTML = '安装已完成<br>卸载入口登记于 HKCU';
    $('inst-footer').innerHTML = `
      <div class="inst-footer-left"><span class="va-subtle" style="font-size:11px">界面演示 · 无程序文件被写入</span></div>
      <div class="inst-footer-right">
        <button class="va-btn" type="button" id="btn-done-view-license">查看许可证说明</button>
        <button class="va-btn va-btn-primary" type="button" id="btn-done-exit">完成</button>
      </div>`;
    $('btn-done-view-license').addEventListener('click', () => toast('发布时将随包附带 LICENSE、第三方声明与 FFmpeg GPL/LGPL 义务说明（阶段七处理）', 3800));
    $('btn-done-exit').addEventListener('click', () => toast('完成按钮演示：未启动外部程序，也未关闭浏览器窗口'));
  }

  function setTextTitle(t) {
    document.getElementById('title-text').textContent = t;
  }

  function showSnapshot(key) {
    st.step = 0;
    st.installPct = 0;
    st.ffmpegPct = 0;
    st.installDone = false;
    st.ffmpegDone = false;
    st.ffmpegCancelled = false;
    st.withFfmpeg = true;
    if (key === 'options') {
      render();
    } else if (key === 'dual-progress') {
      st.step = 1;
      st.installPct = 100;
      st.installDone = true;
      st.ffmpegPct = 42.8;
      st.ffmpegDone = false;
      setTextTitle('正在安装 Video Analyzer');
      renderSteps($('inst-steps'), STEPS, st.step);
      renderProgressSnapshotDual();
    } else if (key === 'ffmpeg-fail') {
      st.step = 1;
      st.installPct = 100;
      st.installDone = true;
      renderSteps($('inst-steps'), STEPS, st.step);
      renderProgress('ffmpeg-fail');
    } else if (key === 'done') {
      st.step = 2;
      st.installPct = 100;
      st.installDone = true;
      st.ffmpegPct = 100;
      st.ffmpegDone = true;
      st.complete = true;
      render();
    }
  }

  function renderProgressSnapshotDual() {
    // Explicit frozen snapshot so screenshots stay deterministic.
    const ff = { badge: '<span class="va-badge va-badge--info">下载中 42.8%</span>', text: '已下载 66.2 MB / 154.6 MB · 18.4 MB/s（示意快照）', right: 'SHA256：待下载完成后校验' };
    $('inst-body').innerHTML = `
      <h1 class="inst-page-title">正在下载 FFmpeg 独立环境</h1>
      <p class="inst-page-desc">注意下方两条进度：软件安装已达 100%，FFmpeg 仍在独立下载，互不争抢同一条进度条。</p>
      <div class="progress-band">
        <div class="band-head"><div class="band-title"><span class="band-marker"></span>软件安装进度</div><span class="band-pct">100%</span></div>
        ${progressHtml(100)}
        ${phasesHtml(100)}
      </div>
      <div class="progress-band">
        <div class="band-head"><div class="band-title"><span class="band-marker band-marker--ffmpeg"></span>FFmpeg 独立环境</div>${ff.badge}</div>
        ${progressHtml(42.8)}
        <div class="band-meta"><span>${ff.text}</span><code>${ff.right}</code></div>
        <div class="ff-metric-grid">
          <div class="ff-metric-cell"><div class="ff-metric-k">构建通道</div><div class="ff-metric-v">Release Full Static</div></div>
          <div class="ff-metric-cell"><div class="ff-metric-k">来源域</div><div class="ff-metric-v">gyan.dev</div></div>
          <div class="ff-metric-cell"><div class="ff-metric-k">SHA256</div><div class="ff-metric-v">未开始（锁定解压）</div></div>
        </div>
      </div>`;
    renderProgressFooter();
  }

  S.mountTitlebar('Video Analyzer 安装程序');
  S.mountHarness(showSnapshot, [
    { key: 'options', label: '目录与选项' },
    { key: 'dual-progress', label: '双进度分离' },
    { key: 'ffmpeg-fail', label: 'FFmpeg 校验失败' },
    { key: 'done', label: '安装完成' },
  ], []);

  // Mark initial harness button active.
  document.querySelector('#harness-scenes [data-scene-key="options"]').setAttribute('aria-pressed', 'true');
  showSnapshot('options');
  window.__VA_INSTALLER__ = { st, showSnapshot };
})();
