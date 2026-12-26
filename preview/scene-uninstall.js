/* Uninstaller scene — retention defaults, explicit path confirmation, typed DELETE gate. Pure UI state. */
(function () {
  const S = window.VAInstShell;
  const { escapeHtml, renderSteps, progressHtml, every, clearSceneTimers } = S;
  const STEPS = ['选择移除内容', '确认与执行', '完成'];
  const BASE = 'E:\\Workbuddy Projects\\.sandbox\\install-root\\VideoAnalyzer';

  const items = [
    { id: 'app', name: '主程序文件', desc: 'VideoAnalyzer.exe、resources/ 与程序运行时文件', sizeText: '84.2 MB', bytes: 84.2e6, path: `${BASE}\\`, checked: true, locked: true, protected: false },
    { id: 'shortcut', name: '桌面与开始菜单快捷方式', desc: '仅删除属于 Video Analyzer 的 .lnk 快捷方式', sizeText: '2 个链接', bytes: 0, path: 'HKCU 快捷方式目标指向本安装目录', checked: true, locked: false, protected: false },
    { id: 'ffmpeg', name: 'FFmpeg 运行环境', desc: '独立下载的 ffmpeg.exe / ffprobe.exe，默认保留', sizeText: '218.4 MB', bytes: 218.4e6, path: `${BASE}\\data\\ffmpeg\\`, checked: false, locked: false, protected: true },
    { id: 'settings', name: '用户配置', desc: '主题、界面布局、最近文件偏好等 settings.json', sizeText: '4.2 KB', bytes: 4200, path: `${BASE}\\data\\settings.json`, checked: false, locked: false, protected: true },
    { id: 'records', name: '分析记录与导出历史', desc: '用户保存的分析结果与历史索引，属于个人数据', sizeText: '12.8 MB', bytes: 12.8e6, path: `${BASE}\\data\\records\\`, checked: false, locked: false, protected: true },
    { id: 'cache', name: '缓存文件', desc: '可再生的临时聚合数据与下载缓存', sizeText: '63.5 MB', bytes: 63.5e6, path: `${BASE}\\data\\cache\\`, checked: false, locked: false, protected: true },
    { id: 'logs', name: '日志文件', desc: '运行与错误日志，排查问题可能仍需保留', sizeText: '8.1 MB', bytes: 8.1e6, path: `${BASE}\\logs\\`, checked: false, locked: false, protected: true },
  ];

  const stageNames = ['正在关闭程序', '正在移除程序文件', '正在清理快捷方式', '正在处理用户数据', '卸载完成'];
  const st = { page: 0, running: false, stageIndex: 0, stagePct: 0, removed: [], preserved: [] };
  const $ = (id) => document.getElementById(id);

  function selectedItems() {
    return items.filter((it) => it.checked);
  }

  function pathHtml(p) {
    return escapeHtml(p).replace(/\\/g, '\\<wbr>');
  }

  function renderPage0() {
    S.modals.close('modal-uninstall-confirm');
    renderSteps($('inst-steps'), STEPS, 0);
    document.getElementById('title-text').textContent = '卸载 Video Analyzer';
    $('inst-sidebar-foot').innerHTML = '默认不删除个人数据<br>FFmpeg 与配置均默认保留';

    $('inst-body').innerHTML = `
      <h1 class="inst-page-title">选择要移除的内容</h1>
      <p class="inst-page-desc">主程序默认移除；FFmpeg、配置、分析记录、缓存与日志默认全部保留。勾选个人数据后需要再次确认。</p>
      <div class="uninstall-summary" id="u-summary" style="margin:0 0 10px"></div>
      <div id="u-list">
        ${items.map((it) => `
          <div class="u-item">
            <input class="u-item-check" type="checkbox" id="u-check-${it.id}" data-uid="${it.id}" ${it.checked ? 'checked' : ''} ${it.locked ? 'disabled' : ''} aria-label="${escapeHtml(it.name)}" />
            <div>
              <div class="u-title-row"><span>${escapeHtml(it.name)}</span>${it.locked ? '<span class="va-badge">主程序必选</span>' : it.protected ? '<span class="va-badge">默认保留</span>' : '<span class="va-badge">可保留</span>'}</div>
              <div class="u-path">${pathHtml(it.path)}</div>
            </div>
            <div class="u-size">${it.sizeText}</div>
          </div>`).join('')}
      </div>
    `;

    items.forEach((it) => {
      const cb = $(`u-check-${it.id}`);
      cb.addEventListener('change', () => {
        it.checked = cb.checked;
        updateSummary();
      });
    });
    updateSummary();

    $('inst-footer').innerHTML = `
      <div class="inst-footer-left"><span class="va-subtle" style="font-size:11px">卸载仅作用于上列明确路径，绝不动用户其他文件</span></div>
      <div class="inst-footer-right">
        <button class="va-btn" type="button" id="btn-uninstall-cancel">取消卸载</button>
        <button class="va-btn va-btn-primary" type="button" id="btn-uninstall-next">卸载选中项</button>
      </div>`;
    $('btn-uninstall-cancel').addEventListener('click', () => S.toast('已取消卸载预览，没有任何文件被改动'));
    $('btn-uninstall-next').addEventListener('click', () => {
      const protectedSelected = selectedItems().filter((it) => it.protected);
      if (protectedSelected.length) openConfirm();
      else {
        st.removed = selectedItems().map((it) => it.name);
        st.preserved = items.filter((it) => !it.checked).map((it) => it.name);
        startExecution();
      }
    });
  }

  function updateSummary() {
    const sel = selectedItems();
    const protectedCount = sel.filter((it) => it.protected).length;
    const mb = sel.reduce((a, b) => a + b.bytes, 0) / 1e6;
    const preserved = items.filter((it) => !it.checked).map((it) => it.name);
    setTextOrHtml('u-summary', `已选 ${sel.length} 项（约 ${mb.toFixed(1)} MB）· ${protectedCount ? `<span style="color:var(--va-inst-uninstall-warning-color)">包含 ${protectedCount} 类受保护数据，将弹出二次确认</span>` : '个人数据与 FFmpeg 保持保留'}`);
  }

  function setTextOrHtml(id, html) {
    $(id).innerHTML = html;
  }

  function openConfirm() {
    const sel = selectedItems();
    const protectedSel = sel.filter((it) => it.protected);
    const rows = sel.map((it) => `<div class="confirm-path-row"><code>${pathHtml(it.path)}</code><span class="va-mono" style="white-space:nowrap">${it.sizeText}</span></div>`).join('');
    $('uninstall-confirm-paths').innerHTML = rows;
    $('uninstall-confirm-sub').textContent = protectedSel.length
      ? `你勾选了 ${protectedSel.map((i) => i.name).join('、')}。这些项目属于个人数据或独立运行环境，删除后无法恢复。`
      : '请确认移除上列程序文件与快捷方式。';
    const input = $('confirm-delete-input');
    input.value = '';
    input.setAttribute('aria-invalid', 'false');
    $('btn-confirm-delete').disabled = true;
    S.modals.open('modal-uninstall-confirm');
  }

  function bindConfirmModal() {
    const input = $('confirm-delete-input');
    input.addEventListener('input', () => {
      const ok = input.value.trim() === 'DELETE';
      $('btn-confirm-delete').disabled = !ok;
      input.setAttribute('aria-invalid', input.value.length > 0 && !ok ? 'true' : 'false');
    });
    $('btn-confirm-delete').addEventListener('click', () => {
      if ($('confirm-delete-input').value.trim() !== 'DELETE') return;
      S.modals.close('modal-uninstall-confirm');
      st.removed = selectedItems().map((it) => it.name);
      st.preserved = items.filter((it) => !it.checked).map((it) => it.name);
      startExecution();
    });
  }

  function startExecution(frozen) {
    clearSceneTimers();
    st.page = 1;
    st.running = true;
    st.stageIndex = 0;
    st.stagePct = 0;
    renderPage1();
    if (frozen) return;
    every(110, () => {
      st.stagePct += 14;
      if (st.stagePct >= 100) {
        st.stagePct = 0;
        st.stageIndex += 1;
        if (st.stageIndex >= stageNames.length) {
          clearSceneTimers();
          st.page = 2;
          st.running = false;
          renderPage2();
          return;
        }
      }
      renderPage1();
    });
  }

  function renderPage1() {
    renderSteps($('inst-steps'), STEPS, 1);
    document.getElementById('title-text').textContent = '正在卸载 Video Analyzer';
    $('inst-body').innerHTML = `
      <h1 class="inst-page-title">${escapeHtml(stageNames[st.stageIndex])}</h1>
      <p class="inst-page-desc">卸载过程不会触碰未在上一步明确勾选的目录。程序运行中的窗口正在由独立卸载助手关闭。</p>
      <div class="progress-band" style="padding-top:4px">
        ${progressHtml(((st.stageIndex + st.stagePct / 100) / stageNames.length) * 100)}
      </div>
      <div class="stage-list">
        ${stageNames.map((name, idx) => {
          const cls = idx < st.stageIndex ? 'is-done' : idx === st.stageIndex ? 'is-active' : '';
          const stateText = idx < st.stageIndex ? '已完成' : idx === st.stageIndex ? '进行中…' : '等待';
          return `<div class="stage-row ${cls}"><span>${name}</span><span class="va-mono" style="font-size:11px">${stateText}</span></div>`;
        }).join('')}
      </div>
    `;
    $('inst-footer').innerHTML = `<div class="inst-footer-left"><span class="va-subtle" style="font-size:11px">界面演示 · 未关闭任何真实进程</span></div><div class="inst-footer-right"><button class="va-btn" type="button" disabled>请稍候…</button></div>`;
  }

  function renderPage2() {
    S.modals.close('modal-uninstall-confirm');
    renderSteps($('inst-steps'), STEPS, 2);
    document.getElementById('title-text').textContent = '卸载完成';
    const removedText = st.removed && st.removed.length ? st.removed.join('、') : '主程序文件、桌面与开始菜单快捷方式';
    const preservedText = st.preserved && st.preserved.length ? st.preserved.join('、') : 'FFmpeg 运行环境、用户配置、分析记录与导出历史、缓存文件、日志文件';
    $('inst-body').innerHTML = `
      <h1 class="inst-page-title">卸载完成</h1>
      <p class="inst-page-desc">Video Analyzer 主程序已从目标目录移除。下方列出已移除与保留的内容，方便核对。</p>
      <div class="done-hero">
        <div class="done-icon">${S.icon('check', 22)}</div>
        <div><div style="font-size:15px;font-weight:600">主程序与快捷方式已移除</div><div class="va-subtle" style="font-size:12px;margin-top:4px">你保留的个人数据仍在原位置，重新安装后可继续使用。</div></div>
      </div>
      <div class="done-summary-item"><div class="done-summary-k">已移除内容</div><div class="done-summary-v">${escapeHtml(removedText)}</div></div>
      <div class="done-summary-item"><div class="done-summary-k">已保留内容（默认未勾选删除）</div><div class="done-summary-v">${escapeHtml(preservedText)}</div></div>
    `;
    $('inst-sidebar-foot').innerHTML = '卸载流程结束<br>预览未删除任何真实文件';
    $('inst-footer').innerHTML = `<div class="inst-footer-left"><span class="va-subtle" style="font-size:11px">所有提示阶段已完成</span></div><div class="inst-footer-right"><button class="va-btn va-btn-primary" type="button" id="btn-uninstall-exit">退出</button></div>`;
    $('btn-uninstall-exit').addEventListener('click', () => S.toast('退出按钮演示：未关闭浏览器，也未删除任何文件'));
  }

  function showSnapshot(key) {
    S.modals.close('modal-uninstall-confirm');
    if (key === 'retention') renderPage0();
    else if (key === 'confirm') {
      renderPage0();
      // Pre-check two protected categories so the warning and gate are visible in review.
      $('u-check-ffmpeg').checked = true; items.find((i) => i.id === 'ffmpeg').checked = true;
      $('u-check-records').checked = true; items.find((i) => i.id === 'records').checked = true;
      updateSummary();
      openConfirm();
    } else if (key === 'running') {
      st.removed = ['主程序文件', '桌面与开始菜单快捷方式'];
      st.preserved = ['FFmpeg 运行环境', '用户配置', '分析记录与导出历史', '缓存文件', '日志文件'];
      st.stageIndex = 2;
      st.stagePct = 40;
      startExecution(true);
    } else if (key === 'done') {
      st.removed = ['主程序文件', '桌面与开始菜单快捷方式'];
      st.preserved = ['FFmpeg 运行环境', '用户配置', '分析记录与导出历史', '缓存文件', '日志文件'];
      st.page = 2;
      renderPage2();
    }
  }

  S.mountTitlebar('卸载 Video Analyzer');
  S.mountHarness(showSnapshot, [
    { key: 'retention', label: '数据保留清单' },
    { key: 'confirm', label: '二次确认与 DELETE 门槛' },
    { key: 'running', label: '分阶段卸载进度' },
    { key: 'done', label: '卸载完成' },
  ]);
  document.querySelector('#harness-scenes [data-scene-key="retention"]').setAttribute('aria-pressed', 'true');
  bindConfirmModal();
  showSnapshot('retention');

  window.__VA_INSTALLER__ = { items, st, showSnapshot, openConfirm };
})();
