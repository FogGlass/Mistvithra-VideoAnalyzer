/* Updater & repair scene — UI-only simulation, separated from FFmpeg updates. */
(function () {
  const S = window.VAInstShell;
  const { escapeHtml, renderSteps, progressHtml } = S;
  const STEPS = ['版本与说明', '下载与校验', '安装与重启'];
  let currentKey = 'notes';
  const $ = (id) => document.getElementById(id);

  function render(key) {
    currentKey = key;
    S.clearSceneTimers();
    const idx = key === 'notes' || key === 'repair' ? 0 : key === 'install-ready' ? 2 : 1;
    renderSteps($('inst-steps'), STEPS, idx);
    document.getElementById('title-text').textContent = key === 'repair' ? 'Video Analyzer 修复程序' : 'Video Analyzer 更新程序';

    if (key === 'notes') {
      $('inst-sidebar-foot').innerHTML = '更新与 FFmpeg 环境解耦<br>用户配置与分析记录默认保留';
      $('inst-body').innerHTML = `
        <h1 class="inst-page-title">检查到可用更新</h1>
        <p class="inst-page-desc">以下版本号与更新内容为视觉评审示意文本，正式版从签名更新清单读取。</p>
        <div class="version-pair">
          <div class="ver-block"><span class="ver-label">当前版本</span>v0.1.0</div>
          <div class="va-subtle" style="text-align:center">→</div>
          <div class="ver-block ver-block--target"><span class="ver-label">目标版本</span>v0.2.0</div>
        </div>
        <div class="release-notes va-scroll">
          <h3>本次更新内容（示意文案）</h3>
          <ul>
            <li>码率曲线支持 PTS 时间戳断档斜线标记与 DTS 回退计数显示。</li>
            <li>区间统计改由后端精确字节聚合，避免总览抽稀带来的均值偏差。</li>
            <li>改善多音轨 MP4/MKV 文件的主音轨选择逻辑。</li>
            <li>安装、更新与卸载界面统一到同一套 Design Tokens。</li>
          </ul>
        </div>
        <div class="disk-check">
          <div><span class="va-muted">FFmpeg 运行环境（独立维护）</span><div class="va-subtle" style="font-size:11px;margin-top:3px">不捆绑进主程序更新进度，可单独检查构建更新</div></div>
          <button class="va-btn va-btn-sm" type="button" id="btn-ff-independent">单独检查 FFmpeg</button>
        </div>
      `;
      $('btn-ff-independent').addEventListener('click', () => S.toast('FFmpeg 更新独立打开“FFmpeg 独立环境管理”界面（见首屏 FFmpeg 弹窗），不阻塞主程序更新'));
      $('inst-footer').innerHTML = `
        <div class="inst-footer-left"><button class="va-btn va-btn-sm va-btn-ghost" type="button" id="btn-enter-repair">切换到修复模式预览</button></div>
        <div class="inst-footer-right"><button class="va-btn" type="button" id="btn-update-later">稍后提醒</button><button class="va-btn va-btn-primary" type="button" id="btn-download-update">下载更新</button></div>`;
      $('btn-enter-repair').addEventListener('click', () => render('repair'));
      $('btn-update-later').addEventListener('click', () => S.toast('预览：稍后提醒不会修改任何配置'));
      $('btn-download-update').addEventListener('click', () => render('downloading'));
    } else if (key === 'downloading') {
      renderDownload('downloading', 56.4);
    } else if (key === 'failed') {
      renderDownload('failed', 58.0);
    } else if (key === 'install-ready') {
      $('inst-sidebar-foot').innerHTML = '签名已验证 · 尚未替换程序文件<br>配置备份将在安装前自动创建';
      $('inst-body').innerHTML = `
        <h1 class="inst-page-title">更新包已就绪，可以安装</h1>
        <p class="inst-page-desc">更新包完整性（SHA256）与签名（minisign 公钥验签）均已通过，当前版本尚未被修改。</p>
        <div class="ledger-row"><span class="lk">目标版本</span><span class="lv va-mono">0.1.0 → 0.2.0（示意）</span></div>
        <div class="ledger-row"><span class="lk">签名校验</span><span class="lv"><span class="va-badge va-badge--ok">通过</span></span></div>
        <div class="ledger-row"><span class="lk">配置与记录</span><span class="lv">自动备份 settings.json 与分析记录索引</span></div>
        <div class="inline-warning">Windows 安装限制：点击“安装并重启”后，主程序窗口会自动关闭；由我们的外部更新器 GUI 继续显示文件替换进度，完成后自动重新打开应用，不弹出 NSIS/MSI 默认向导。</div>
      `;
      $('inst-footer').innerHTML = `
        <div class="inst-footer-left"><button class="va-btn va-btn-sm va-btn-ghost" type="button" id="btn-back-notes">返回版本说明</button></div>
        <div class="inst-footer-right"><button class="va-btn" type="button" id="btn-restart-later">稍后手动重启</button><button class="va-btn va-btn-primary" type="button" id="btn-do-install">安装并重启</button></div>`;
      $('btn-back-notes').addEventListener('click', () => render('notes'));
      $('btn-restart-later').addEventListener('click', () => S.toast('已选择稍后重启：当前版本继续可用，更新包保留在待安装缓存中'));
      $('btn-do-install').addEventListener('click', () => S.toast('预览演示：正式流程会启动外部 Tauri GUI 更新器并退出主程序，本页面不执行任何文件替换', 3600));
    } else if (key === 'repair') {
      renderRepair();
    }
  }

  function renderDownload(kind, pct) {
    $('inst-sidebar-foot').innerHTML = '下载可后台进行<br>取消不会破坏当前版本与配置';
    const failed = kind === 'failed';
    $('inst-body').innerHTML = `
      <h1 class="inst-page-title">${failed ? '更新下载未完成' : '正在下载更新包'}</h1>
      <p class="inst-page-desc">当前运行的 v0.1.0 在下载完成并通过签名校验前不会被替换。</p>
      <div class="progress-band">
        <div class="band-head"><div class="band-title"><span class="band-marker"></span>主程序更新包（v0.2.0 · 示意）</div><span class="band-pct">${failed ? '已中止' : `${pct.toFixed(1)}%`}</span></div>
        ${progressHtml(pct, false, failed ? 'error' : '')}
        <div class="band-meta"><span>${failed ? '已下载部分保留于待清理临时目录' : '正在从 HTTPS 更新源下载（18.2 MB/s 示意）'}</span><code>24.6 / 43.8 MB（示意大小）</code></div>
      </div>
      <div class="ledger-row"><span class="lk">SHA256 完整性</span><span class="lv">${failed ? '未执行' : '待计算'}</span></div>
      <div class="ledger-row"><span class="lk">minisign 签名</span><span class="lv">${failed ? '未开始' : '待校验'}</span></div>
      ${failed ? `<div class="inline-error">网络连接中断（演示状态）。现有版本未受影响：已保留现有程序、settings.json 与全部分析记录；没有任何半成品文件被放进安装目录。</div>` : ''}
    `;
    if (failed) {
      $('inst-footer').innerHTML = `<div class="inst-footer-left"><span class="va-subtle" style="font-size:11px">回滚保障：现有版本未受影响</span></div><div class="inst-footer-right"><button class="va-btn" type="button" id="btn-fail-close">关闭</button><button class="va-btn va-btn-primary" type="button" id="btn-fail-retry">重试下载</button></div>`;
      $('btn-fail-close').addEventListener('click', () => render('notes'));
      $('btn-fail-retry').addEventListener('click', () => render('downloading'));
    } else {
      $('inst-footer').innerHTML = `<div class="inst-footer-left"><button class="va-btn va-btn-sm va-btn-ghost" type="button" id="btn-bg-dl">后台继续下载</button></div><div class="inst-footer-right"><button class="va-btn" type="button" id="btn-cancel-dl">取消下载</button><button class="va-btn va-btn-primary" type="button" disabled>下载完成后安装</button></div>`;
      $('btn-bg-dl').addEventListener('click', () => S.toast('预览：主界面可继续使用，下载在后台继续并同步状态栏进度'));
      $('btn-cancel-dl').addEventListener('click', () => { S.toast('已取消更新下载，当前版本未受影响'); render('failed'); });
    }
  }

  function renderRepair() {
    $('inst-sidebar-foot').innerHTML = '修复模式不会卸载个人数据<br>默认只重放程序文件与快捷方式';
    $('inst-body').innerHTML = `
      <h1 class="inst-page-title">修复 Video Analyzer</h1>
      <p class="inst-page-desc">用于修复缺失或损坏的程序文件、快捷方式。默认保留 FFmpeg 与用户数据。</p>
      <div class="ledger-row"><span class="lk">安装目录</span><span class="lv va-mono">E:\\Workbuddy Projects\\.sandbox\\install-root\\VideoAnalyzer</span></div>
      <div class="ledger-row"><span class="lk">程序完整性</span><span class="lv"><span class="va-badge va-badge--caution">示意：检测到缺失资源</span></span></div>
      <div class="opt-list" style="margin-top:14px">
        <div class="opt-item"><label class="va-check"><input type="checkbox" checked disabled /><span>修复主程序文件与运行时资源（必选）</span></label></div>
        <div class="opt-item"><label class="va-check"><input type="checkbox" checked /><span>修复桌面与开始菜单快捷方式</span></label></div>
        <div class="opt-item"><label class="va-check"><input type="checkbox" /><span>同时重新验证 / 修复 FFmpeg 运行环境（独立确认）</span></label><span class="opt-sub">用户配置 settings.json 与分析记录始终不在修复删除范围内。</span></div>
      </div>
    `;
    $('inst-footer').innerHTML = `<div class="inst-footer-left"><button class="va-btn va-btn-sm va-btn-ghost" type="button" id="btn-repair-back">返回更新页</button></div><div class="inst-footer-right"><button class="va-btn" type="button" id="btn-repair-cancel">取消</button><button class="va-btn va-btn-primary" type="button" id="btn-run-repair">开始修复</button></div>`;
    $('btn-repair-back').addEventListener('click', () => render('notes'));
    $('btn-repair-cancel').addEventListener('click', () => render('notes'));
    $('btn-run-repair').addEventListener('click', () => S.toast('预览：修复将重放受管程序文件，不删除 settings.json、分析记录或未勾选的 FFmpeg', 3400));
  }

  S.mountTitlebar('Video Analyzer 更新程序');
  S.mountHarness(render, [
    { key: 'notes', label: '版本与更新日志' },
    { key: 'downloading', label: '下载进度' },
    { key: 'failed', label: '失败保护' },
    { key: 'install-ready', label: '待安装重启' },
    { key: 'repair', label: '修复模式' },
  ]);
  document.querySelector('#harness-scenes [data-scene-key="notes"]').setAttribute('aria-pressed', 'true');
  render('notes');
  window.__VA_INSTALLER__ = { render, get currentKey() { return currentKey; } };
})();
