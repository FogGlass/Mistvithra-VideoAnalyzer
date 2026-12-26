/* Shared shell helpers for install/update/uninstall visual previews. Pure DOM state, zero I/O. */
(function (root) {
  'use strict';

  const { createToast, ModalManager } = root.VAUIKit;
  const I = root.VAIcons.icon;
  const modals = new ModalManager();
  const toast = createToast(document.getElementById('toast'));

  function escapeHtml(value) {
    return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  let timers = [];
  function clearSceneTimers() {
    timers.forEach((id) => clearInterval(id));
    timers = [];
  }
  function every(ms, fn) {
    const id = setInterval(fn, ms);
    timers.push(id);
    return id;
  }

  function renderSteps(rootEl, labels, activeIdx) {
    rootEl.innerHTML = '';
    labels.forEach((label, idx) => {
      const div = document.createElement('div');
      const done = idx < activeIdx;
      const active = idx === activeIdx;
      div.className = `inst-step${active ? ' is-active' : ''}${done ? ' is-done' : ''}`;
      div.innerHTML = `<div class="inst-step-left"><span class="inst-step-num">${done ? I('check', 12) : `0${idx + 1}`}</span><span>${escapeHtml(label)}</span></div>`;
      rootEl.appendChild(div);
    });
  }

  function progressHtml(pct, indeterminate, tone) {
    const val = Math.max(0, Math.min(100, Number(pct) || 0));
    const cls = `${indeterminate ? ' is-indeterminate' : ''}${tone === 'error' ? ' is-error' : ''}`;
    return `<div class="band-bar-track${cls}"><div class="band-bar-fill" style="--va-band-pct:${val}%"></div></div>`;
  }

  function mountHarness(onScene, scenes) {
    const holder = document.getElementById('harness-scenes');
    holder.innerHTML = '';
    scenes.forEach((s) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'va-btn va-btn-sm';
      b.textContent = s.label;
      b.dataset.sceneKey = s.key;
      b.addEventListener('click', () => {
        clearSceneTimers();
        onScene(s.key);
        holder.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x.dataset.sceneKey === s.key ? 'true' : 'false'));
      });
      holder.appendChild(b);
    });

    document.querySelectorAll('[data-inst-theme]').forEach((b) => b.addEventListener('click', () => {
      const mode = b.dataset.instTheme;
      document.documentElement.setAttribute('data-theme', mode);
      document.querySelectorAll('[data-inst-theme]').forEach((x) => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
      document.getElementById('inst-theme-btn').innerHTML = I(mode === 'light' ? 'sun' : mode === 'dark' ? 'moon' : 'settings', 14);
    }));
  }

  function mountTitlebar(title, onClosePreview) {
    document.getElementById('title-ico').innerHTML = I('package', 13);
    document.getElementById('title-text').textContent = title;
    document.getElementById('inst-theme-btn').innerHTML = I('moon', 14);
    document.getElementById('inst-close-btn').innerHTML = I('x', 14);
    document.getElementById('inst-theme-btn').addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme');
      const next = cur === 'dark' ? 'light' : cur === 'light' ? 'system' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      document.getElementById('inst-theme-btn').innerHTML = I(next === 'light' ? 'sun' : next === 'dark' ? 'moon' : 'settings', 14);
      document.querySelectorAll('[data-inst-theme]').forEach((x) => x.setAttribute('aria-pressed', x.dataset.instTheme === next ? 'true' : 'false'));
    });
    document.getElementById('inst-close-btn').addEventListener('click', () => {
      clearSceneTimers();
      if (onClosePreview) onClosePreview();
      else window.location.href = './index.html';
    });
  }

  root.VAInstShell = { modals, toast, escapeHtml, clearSceneTimers, every, renderSteps, progressHtml, mountHarness, mountTitlebar, icon: I };
})(typeof globalThis !== 'undefined' ? globalThis : window);
