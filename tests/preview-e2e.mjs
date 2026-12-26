/*
 * End-to-end verification of Stage-2 static HTML design previews using system Edge in headless mode
 * over Chrome DevTools Protocol (Node 22 built-in WebSocket/fetch; zero package installs).
 * All browser profiles, caches and temp dirs are pinned inside E:\Workbuddy Projects.
 * Edge is terminated strictly by our spawned PID tree (/PID /T), never by image name.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const TMP_BASE = path.join(ROOT, '.tmp');
const EDGE_TMP = path.join(TMP_BASE, 'edge-e2e-tmp');
const EDGE_PROFILE = path.join(TMP_BASE, 'edge-e2e-profile');
const EDGE_LOCAL = path.join(TMP_BASE, 'edge-e2e-localappdata');
const EDGE_ROAM = path.join(TMP_BASE, 'edge-e2e-appdata');
const SHOTS_DIR = path.join(ROOT, 'preview', 'screenshots');
const FIXTURE = path.join(TMP_BASE, 'fixtures', 'real_sample.mp4');

for (const d of [EDGE_TMP, EDGE_PROFILE, EDGE_LOCAL, EDGE_ROAM, SHOTS_DIR]) fs.mkdirSync(d, { recursive: true });
if (!fs.existsSync(EDGE)) throw new Error(`Edge binary not found: ${EDGE}`);
if (!fs.existsSync(FIXTURE)) throw new Error(`Fixture missing: ${FIXTURE}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launchEdge() {
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--noerrdialogs',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-crash-reporter',
    '--disable-breakpad',
    '--metrics-recording-only',
    '--no-pings',
    '--remote-debugging-port=0',
    `--user-data-dir=${EDGE_PROFILE}`,
    'about:blank',
  ];
  const child = spawn(EDGE, args, {
    env: {
      ...process.env,
      TEMP: EDGE_TMP,
      TMP: EDGE_TMP,
      TMPDIR: EDGE_TMP,
      LOCALAPPDATA: EDGE_LOCAL,
      APPDATA: EDGE_ROAM,
      HOME: EDGE_TMP,
      XDG_CACHE_HOME: EDGE_LOCAL,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stderr = '';
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for DevTools endpoint.\n${stderr}`)), 20000);
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      const m = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Edge exited early (${code}).\n${stderr}`));
    });
  });

  let targets = null;
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      targets = list.filter((t) => t.type === 'page');
      if (targets.length) break;
    } catch (_) { /* browser endpoint still warming */ }
    await sleep(100);
  }
  if (!targets || !targets.length) throw new Error('No DevTools page target found.');

  const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let idSeq = 0;
  const pending = new Map();
  let pageErrors = [];

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(`${msg.error.message}: ${JSON.stringify(msg.error.data || '')}`));
      else p.resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      const frame = d.stackTrace?.callFrames?.[0];
      const loc = frame ? `${frame.url.split('/').pop()}:${frame.lineNumber + 1}` : `${d.url || ''}:${(d.lineNumber || 0) + 1}`;
      pageErrors.push(`exception: ${d.exception?.description || d.text} [${loc}]`);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      pageErrors.push(`console.error: ${msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
    } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      const e = msg.params.entry;
      if (!String(e.url || '').startsWith('data:')) pageErrors.push(`log.error: ${e.text} ${e.url || ''}`);
    }
  });

  function send(method, params = {}) {
    const id = ++idSeq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 25000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evalJs(expression) {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error(`Runtime.evaluate failed: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
    }
    return res.result.value;
  }

  await send('Page.enable');
  await send('Runtime.enable');
  await send('DOM.enable');
  await send('Log.enable');

  function close() {
    try { ws.close(); } catch (_) { /* ignore */ }
    try {
      execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } catch (_) {
      try { child.kill(); } catch (_) { /* already gone */ }
    }
  }

  async function navigate(relFile, vp = { w: 1440, h: 900 }, query = '', readyExpr = 'true') {
    const [baseQuery, hashPart] = query.includes('#') ? query.split('#') : [query, ''];
    const suffix = (baseQuery ? `?${baseQuery}` : '') + (hashPart ? `#${hashPart}` : '');
    const url = pathToFileURL(path.join(ROOT, 'preview', relFile)).href + suffix;
    await send('Emulation.setDeviceMetricsOverride', { width: vp.w, height: vp.h, deviceScaleFactor: vp.dpr || 1, mobile: false });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: vp.osScheme || 'dark' }] });
    pageErrors = [];
    await send('Page.navigate', { url });
    let ok = false;
    for (let i = 0; i < 100; i += 1) {
      try {
        const ready = await evalJs(`document.readyState === 'complete' && (${readyExpr})`);
        if (ready) { ok = true; break; }
      } catch (_) { /* context swapping during navigation */ }
      await sleep(50);
    }
    if (!ok) throw new Error(`Page did not become ready: ${relFile}?${query}\nBrowser errors:\n${pageErrors.join('\n')}`);
    await sleep(280);
    return () => pageErrors;
  }

  async function pressKey(key, code, vk, modifiers = 0) {
    const text = key.length === 1 && !modifiers ? key : undefined;
    await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers, text });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
    await sleep(90);
  }

  async function mouse(type, x, y, extra = {}) {
    await send('Input.dispatchMouseEvent', { type, x: Math.round(x), y: Math.round(y), ...extra });
  }

  async function screenshot(name, clipSelector) {
    const params = { format: 'png', captureBeyondViewport: Boolean(clipSelector) };
    if (clipSelector) {
      const rect = await evalJs(`(() => { const r = document.querySelector(${JSON.stringify(clipSelector)}).getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; })()`);
      params.clip = { ...rect, scale: 1 };
    }
    const res = await send('Page.captureScreenshot', params);
    const file = path.join(SHOTS_DIR, `${name}.png`);
    fs.writeFileSync(file, Buffer.from(res.data, 'base64'));
    return file;
  }

  return { send, evalJs, navigate, pressKey, mouse, screenshot, close, getErrors: () => pageErrors };
}

const results = [];
const errorsLog = [];

async function runTest(name, fn) {
  try {
    await fn();
    results.push({ name, pass: true });
    console.log(`PASS  ${name}`);
  } catch (err) {
    const extra = browser.getErrors().length ? `\n      Browser errors: ${browser.getErrors().join(' | ')}` : '';
    results.push({ name, pass: false, error: err.message + extra });
    console.error(`FAIL  ${name}\n      ${err.message}${extra}`);
  }
}

const browser = await launchEdge();
try {
  /* ---------------- Workbench E2E ---------------- */
  let checkWorkbenchErrors;
  await runTest('Workbench boots offline with ECharts canvas and zero runtime errors', async () => {
    checkWorkbenchErrors = await browser.navigate('index.html', { w: 1440, h: 900 }, '', '!!window.__VA_PREVIEW__');
    const info = await browser.evalJs(`(() => {
      const c = window.__VA_PREVIEW__.chart;
      return {
        seriesCount: c.chart.getOption().series.length,
        canvasCount: document.querySelectorAll('#bitrate-chart canvas').length,
        chartH: c.el.clientHeight,
        badge: document.getElementById('sample-badge').textContent,
        theme: document.documentElement.getAttribute('data-theme'),
        totalDefault: window.__VA_PREVIEW__.state.visible.total,
        hiddenModalDisplay: getComputedStyle(document.getElementById('modal-about')).display,
      };
    })()`);
    assert.equal(info.theme, 'dark');
    assert.equal(info.seriesCount, 7);
    assert.equal(info.totalDefault, false, 'total defaults off to avoid covering the primary video line');
    assert.equal(info.hiddenModalDisplay, 'none', '[hidden] must win over .va-modal-backdrop display:flex');
    assert.ok(info.canvasCount >= 1, 'ECharts canvas must exist');
    assert.ok(info.chartH > 380, `main chart area height should be generous at 1440x900, got ${info.chartH}`);
    assert.equal(info.badge, '设计示意数据');
    const fontLoaded = await browser.evalJs(`getComputedStyle(document.body).fontFamily.includes('Segoe UI Variable') && getComputedStyle(document.body).backgroundColor !== 'rgba(0, 0, 0, 0)'`);
    assert.equal(fontLoaded, true, 'tokens.css and components.css must actually load and apply');
    assert.deepEqual(checkWorkbenchErrors(), []);
    await browser.screenshot('01-workbench-dark-1440x900');
  });

  await runTest('Bucket-width switching conserves video bytes in UI state', async () => {
    const res = await browser.evalJs(`(() => {
      const p = window.__VA_PREVIEW__;
      const before = p.state.buckets.reduce((a, b) => a + b.videoBytes, 0);
      const sel = document.getElementById('sel-bucket');
      sel.value = '0.5'; sel.dispatchEvent(new Event('change'));
      const mid = p.state.buckets.reduce((a, b) => a + b.videoBytes, 0);
      const lenMid = p.state.buckets.length;
      sel.value = '1'; sel.dispatchEvent(new Event('change'));
      const after = p.state.buckets.reduce((a, b) => a + b.videoBytes, 0);
      return { before, mid, after, lenMid };
    })()`);
    assert.equal(res.lenMid, 1200);
    assert.equal(res.before, res.mid);
    assert.equal(res.mid, res.after);
  });

  await runTest('Series toggles & V/A/T keyboard shortcuts update curve visibility and audio lane', async () => {
    await browser.evalJs(`document.getElementById('toggle-audio').click()`);
    let st = await browser.evalJs(`({ audio: window.__VA_PREVIEW__.state.visible.audio, pressed: document.getElementById('toggle-audio').getAttribute('aria-pressed') })`);
    assert.deepEqual(st, { audio: false, pressed: 'false' });
    await browser.pressKey('a', 'KeyA', 65);
    st = await browser.evalJs(`({ audio: window.__VA_PREVIEW__.state.visible.audio, pressed: document.getElementById('toggle-audio').getAttribute('aria-pressed') })`);
    assert.deepEqual(st, { audio: true, pressed: 'true' });

    await browser.pressKey('v', 'KeyV', 86);
    st = await browser.evalJs(`window.__VA_PREVIEW__.state.visible.video`);
    assert.equal(st, false);
    await browser.pressKey('v', 'KeyV', 86);
    st = await browser.evalJs(`window.__VA_PREVIEW__.state.visible.video`);
    assert.equal(st, true);

    // Total curve can be turned on and uses short-dash style so it never hides blue video line.
    await browser.pressKey('t', 'KeyT', 84);
    const totalStyle = await browser.evalJs(`(() => { const s = window.__VA_PREVIEW__.chart.seriesConfigs.find(s => s.id === 's-total'); return { on: window.__VA_PREVIEW__.state.visible.total, type: s.lineStyle.type }; })()`);
    assert.equal(totalStyle.on, true);
    assert.ok(Array.isArray(totalStyle.type), 'total line uses dash array');
    await browser.pressKey('t', 'KeyT', 84);
  });

  await runTest('Real mouse left-drag brush selects bucket-aligned interval and updates stats', async () => {
    const coords = await browser.evalJs(`(() => {
      const c = window.__VA_PREVIEW__.chart;
      const r = c.el.getBoundingClientRect();
      const p1 = c.chart.convertToPixel({ gridIndex: 0 }, [120, 5]);
      const p2 = c.chart.convertToPixel({ gridIndex: 0 }, [140, 5]);
      return { x1: r.left + p1[0], x2: r.left + p2[0], y: r.top + 120 };
    })()`);
    await browser.mouse('mousePressed', coords.x1, coords.y, { button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 10; i += 1) {
      await browser.mouse('mouseMoved', coords.x1 + ((coords.x2 - coords.x1) * i) / 10, coords.y, { button: 'left', buttons: 1 });
    }
    await browser.mouse('mouseReleased', coords.x2, coords.y, { button: 'left', buttons: 0, clickCount: 1 });
    await sleep(120);

    const out = await browser.evalJs(`(() => {
      const p = window.__VA_PREVIEW__;
      const sel = p.chart.selection;
      return { sel, label: document.getElementById('stat-label-avg').textContent, avgText: document.getElementById('stat-avg').textContent, badge: document.getElementById('sel-state-badge').textContent };
    })()`);
    assert.ok(out.sel, 'selection should exist after left-drag');
    assert.ok(Math.abs(out.sel.start - 120) <= 1, `expected start ~120s, got ${out.sel.start}`);
    assert.ok(Math.abs(out.sel.end - 140) <= 1, `expected end ~140s, got ${out.sel.end}`);
    assert.equal(out.label, '选区平均码率（视频包）');
    assert.equal(out.badge, '选区');
    assert.ok(Number(out.avgText) > 1, 'selection average bitrate should be a positive computed value');
  });

  await runTest('Hover tooltip shows bucket window, series values and honest P/B note', async () => {
    const pt = await browser.evalJs(`(() => {
      const c = window.__VA_PREVIEW__.chart;
      const r = c.el.getBoundingClientRect();
      const p = c.chart.convertToPixel({ gridIndex: 0 }, [60, 10]);
      return { x: r.left + p[0], y: r.top + 120 };
    })()`);
    await browser.mouse('mouseMoved', pt.x, pt.y, { button: 'none', buttons: 0 });
    await sleep(220);
    const tip = await browser.evalJs(`(() => {
      const el = document.querySelector('#bitrate-chart .tt-box');
      return el ? el.innerText : '';
    })()`);
    assert.ok(tip.includes('桶均值'), `tooltip missing bucket label: ${tip}`);
    assert.ok(tip.includes('视频码率') && tip.includes('音频码率'), `tooltip missing series: ${tip}`);
    assert.ok(tip.includes('非瞬时单帧码率'), 'tooltip must clarify non-instantaneous bucket average');
    assert.ok(/关键帧包|P\/B 需帧扫描/.test(tip), 'tooltip must handle keyframe or P/B availability honestly');
  });

  await runTest('Selection tooltip screenshot (clean composition)', async () => {
    // Reset selection and set a right-side interval, hover on left side for side-by-side visibility.
    await browser.evalJs(`window.__VA_PREVIEW__.chart.setSelection({ start: 395, end: 440 }, true)`);
    const pt = await browser.evalJs(`(() => {
      const c = window.__VA_PREVIEW__.chart;
      const r = c.el.getBoundingClientRect();
      const p = c.chart.convertToPixel({ gridIndex: 0 }, [95, 10]);
      return { x: r.left + p[0], y: r.top + 120 };
    })()`);
    await browser.mouse('mouseMoved', pt.x, pt.y, { button: 'none', buttons: 0 });
    await sleep(220);
    await browser.screenshot('02-workbench-selection-tooltip');
    await browser.mouse('mouseMoved', 20, 12, { button: 'none', buttons: 0 });
    await browser.evalJs(`window.__VA_PREVIEW__.chart.setSelection(null, true)`);
  });

  await runTest('Wheel zoom enters local view; reset returns to global view', async () => {
    const pt = await browser.evalJs(`(() => { const r = document.getElementById('bitrate-chart').getBoundingClientRect(); return { x: r.left + r.width * 0.5, y: r.top + 120 }; })()`);
    await browser.mouse('mouseMoved', pt.x, pt.y, { button: 'none', buttons: 0 });
    await browser.mouse('mouseWheel', pt.x, pt.y, { deltaX: 0, deltaY: -240 });
    await sleep(250);
    const labelZoom = await browser.evalJs(`document.getElementById('visible-range-label').textContent`);
    assert.ok(labelZoom.includes('局部视图'), `expected local view after wheel zoom, got: ${labelZoom}`);
    await browser.evalJs(`document.getElementById('btn-reset-zoom').click()`);
    await sleep(180);
    const labelReset = await browser.evalJs(`document.getElementById('visible-range-label').textContent`);
    assert.ok(labelReset.includes('全局视图'), `expected global view after reset, got: ${labelReset}`);
  });

  await runTest('Peak/jump/fluctuation inspector lists populate and clicking locates interval', async () => {
    await browser.evalJs(`document.querySelector('[data-itab="peaks"]').click()`);
    for (const mode of ['top', 'jump', 'fluct']) {
      await browser.evalJs(`document.querySelector('[data-pmode="${mode}"]').click()`);
      const cnt = await browser.evalJs(`document.querySelectorAll('#peak-list .peak-row').length`);
      assert.ok(cnt > 0, `peak list ${mode} should not be empty`);
    }
    await browser.evalJs(`document.querySelector('[data-pmode="top"]').click()`);
    await browser.evalJs(`document.querySelector('#peak-list .peak-row').click()`);
    const hasSel = await browser.evalJs(`!!window.__VA_PREVIEW__.chart.selection`);
    assert.equal(hasSel, true);
    await browser.pressKey('Escape', 'Escape', 27);
    const cleared = await browser.evalJs(`window.__VA_PREVIEW__.chart.selection === null`);
    assert.equal(cleared, true);
    await browser.evalJs(`document.querySelector('[data-itab="detail"]').click()`);
  });

  await runTest('Async analysis progress can be cancelled and actually stops', async () => {
    await browser.evalJs(`document.getElementById('btn-reload').click()`);
    await sleep(320);
    const running = await browser.evalJs(`({ hidden: document.getElementById('status-progress-wrap').hidden, disabled: document.getElementById('btn-reload').disabled, txt: document.getElementById('status-text').textContent })`);
    assert.equal(running.hidden, false);
    assert.equal(running.disabled, true);
    await browser.evalJs(`document.getElementById('btn-cancel-task').click()`);
    await sleep(250);
    const after = await browser.evalJs(`({ hidden: document.getElementById('status-progress-wrap').hidden, disabled: document.getElementById('btn-reload').disabled, txt: document.getElementById('status-text').textContent })`);
    assert.equal(after.hidden, true);
    assert.equal(after.disabled, false);
    assert.ok(after.txt.includes('已取消分析'));
  });

  await runTest('FFmpeg modal blocks extraction on SHA256 failure, runs in background when modal closes, supports cancel', async () => {
    await browser.evalJs(`document.getElementById('btn-side-ffmpeg').click()`);
    await sleep(120);
    await browser.evalJs(`document.querySelector('[data-ffs="verify-fail"]').click()`);
    const fail = await browser.evalJs(`({
      head: document.getElementById('ff-headline').textContent,
      s2: document.getElementById('ff-s2-badge').textContent,
      s3: document.getElementById('ff-s3-badge').textContent,
    })`);
    assert.ok(fail.head.includes('已阻止解压与运行'));
    assert.equal(fail.s2, '校验失败');
    assert.equal(fail.s3, '已锁定');

    await browser.evalJs(`window.__VA_PREVIEW__.renderFfScenario('verify-fail'); document.getElementById('modal-ffmpeg').hidden = false;`);
    await sleep(160); // allow 80ms progress width transition to settle at exact state
    await browser.screenshot('06-ffmpeg-verify-fail-modal', '.va-modal');

    // Retry triggers download task; closing modal must NOT stop it (non-blocking background task).
    await browser.evalJs(`document.getElementById('ff-btn-action').click()`);
    await sleep(250);
    await browser.evalJs(`document.getElementById('modal-ffmpeg').hidden = true;`);
    await sleep(350);
    const bg = await browser.evalJs(`({
      modalHidden: document.getElementById('modal-ffmpeg').hidden,
      statusLabel: document.getElementById('status-ff-label').textContent,
      cancelEnabled: !document.getElementById('ff-btn-cancel').disabled,
    })`);
    assert.equal(bg.modalHidden, true);
    assert.ok(bg.statusLabel.includes('FFmpeg'), 'status bar should keep showing FFmpeg background task');
    assert.equal(bg.cancelEnabled, true, 'FFmpeg task must still be running after modal closed');

    // Reopen and capture downloading progress.
    await browser.evalJs(`window.__VA_PREVIEW__.modals.open('modal-ffmpeg')`);
    await sleep(120);
    await browser.screenshot('07-ffmpeg-downloading-modal', '.va-modal');

    await browser.evalJs(`document.getElementById('ff-btn-cancel').click()`);
    const cancelled = await browser.evalJs(`({ head: document.getElementById('ff-headline').textContent, cancelDisabled: document.getElementById('ff-btn-cancel').disabled })`);
    assert.ok(cancelled.head.includes('已取消'));
    assert.equal(cancelled.cancelDisabled, true);
    await browser.evalJs(`window.__VA_PREVIEW__.renderFfScenario('ready'); document.getElementById('modal-ffmpeg').hidden = true;`);
  });

  await runTest('Real local video file selection shows only true name/size and suppresses sample curve', async () => {
    const res = await browser.evalJs(`(async () => {
      const { modals } = window.__VA_PREVIEW__;
      modals.open('modal-open');
      return true;
    })()`);
    assert.equal(res, true);
    const doc = await browser.send('DOM.getDocument');
    const node = await browser.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#input-file' });
    await browser.send('DOM.setFileInputFiles', { files: [FIXTURE], nodeId: node.nodeId });
    await browser.evalJs(`document.getElementById('input-file').dispatchEvent(new Event('change', { bubbles: true }))`);
    await sleep(150);

    const out = await browser.evalJs(`(() => ({
      mode: window.__VA_PREVIEW__.state.mode,
      name: document.getElementById('file-name').textContent,
      overlayShown: !document.getElementById('empty-overlay').hidden,
      avg: document.getElementById('stat-avg').textContent,
      codec: document.getElementById('meta-codec').textContent,
      sizeText: document.getElementById('c-size').textContent,
    }))()`);
    assert.equal(out.mode, 'local-basic');
    assert.equal(out.name, 'real_sample.mp4');
    assert.equal(out.overlayShown, true);
    assert.equal(out.avg, '—', 'must not display sample bitrate for a real unanalyzed file');
    assert.ok(out.codec.includes('待后端分析'));
    assert.ok(out.sizeText.includes('B)'), 'real byte size must come from File API');
    assert.deepEqual(checkWorkbenchErrors(), []);

    await browser.evalJs(`document.getElementById('btn-back-sample').click()`);
    const back = await browser.evalJs(`({ mode: window.__VA_PREVIEW__.state.mode, overlayHidden: document.getElementById('empty-overlay').hidden })`);
    assert.deepEqual(back, { mode: 'sample', overlayHidden: true });
  });

  await runTest('Menus open/close with keyboard and Ctrl+O does not invoke browser file dialog', async () => {
    await browser.evalJs(`document.querySelector('.menu-top').click()`);
    assert.equal(await browser.evalJs(`document.getElementById('menu-popup').hidden`), false);
    await browser.pressKey('Escape', 'Escape', 27);
    assert.equal(await browser.evalJs(`document.getElementById('menu-popup').hidden`), true);
    await browser.pressKey('o', 'KeyO', 79, 2); // Ctrl modifier = 2
    assert.equal(await browser.evalJs(`!document.getElementById('modal-open').hidden`), true);
    await browser.pressKey('Escape', 'Escape', 27);
    assert.equal(await browser.evalJs(`document.getElementById('modal-open').hidden`), true);
  });

  await runTest('Light theme at 1440x900 renders cleanly and has zero runtime errors', async () => {
    const errs = await browser.navigate('index.html', { w: 1440, h: 900 }, 'theme=light', '!!window.__VA_PREVIEW__');
    await browser.screenshot('03-workbench-light-1440x900');
    assert.deepEqual(errs(), []);
  });

  await runTest('Compact 1366x768 viewport keeps chart legible without page overflow', async () => {
    const errs = await browser.navigate('index.html', { w: 1366, h: 768 }, '', '!!window.__VA_PREVIEW__');
    const m = await browser.evalJs(`({ scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth, plotH: window.__VA_PREVIEW__.chart.el.clientHeight })`);
    assert.ok(m.scrollW <= m.innerW, `horizontal overflow at 1366x768: ${m.scrollW} > ${m.innerW}`);
    assert.ok(m.plotH > 230, `chart plot too small at 1366x768: ${m.plotH}`);
    await browser.screenshot('04-workbench-dark-1366x768');
    assert.deepEqual(errs(), []);
  });

  await runTest('GOP view enables keyframe markers and adjusted bucket width', async () => {
    await browser.navigate('index.html', { w: 1440, h: 900 }, '', '!!window.__VA_PREVIEW__');
    await browser.evalJs(`document.querySelector('[data-view="gop"]').click()`);
    await sleep(200);
    const m = await browser.evalJs(`({
      kf: window.__VA_PREVIEW__.state.showKeyframes,
      bucket: window.__VA_PREVIEW__.state.bucketSec,
      title: document.getElementById('chart-title').textContent,
    })`);
    assert.equal(m.kf, true);
    assert.ok(m.bucket <= 0.5);
    assert.ok(m.title.includes('GOP'));
    // Zoom into a local window so individual keyframe markers are spaced and visible.
    await browser.evalJs(`window.__VA_PREVIEW__.chart.setZoomSeconds(80, 150)`);
    await sleep(300);
    const kfShown = await browser.evalJs(`window.__VA_PREVIEW__.chart.seriesConfigs.find(s => s.id === 's-keyframes').data.length`);
    assert.ok(kfShown > 10 && kfShown <= 80, `expected spaced local keyframe markers, got ${kfShown}`);
    await browser.screenshot('05-workbench-gop-1440x900');
  });

  /* ---------------- Design Tokens specimen page ---------------- */
  await runTest('Tokens page renders swatches and proves live root-token sync into installer references', async () => {
    const errs = await browser.navigate('tokens.html', { w: 1440, h: 1120 }, '', 'document.querySelectorAll(".swatch-tile").length === 16');
    await browser.screenshot('08-tokens-dark');
    const before = await browser.evalJs(`getComputedStyle(document.querySelector('.inst-step-bar')).backgroundColor`);
    await browser.evalJs(`document.getElementById('btn-token-sync-demo').click()`);
    const after = await browser.evalJs(`getComputedStyle(document.querySelector('.inst-step-bar')).backgroundColor`);
    assert.notEqual(before, after, 'installer indicator bar must react when root --va-color-accent changes');
    await browser.evalJs(`document.getElementById('btn-token-sync-reset').click()`);
    const restored = await browser.evalJs(`getComputedStyle(document.querySelector('.inst-step-bar')).backgroundColor`);
    assert.equal(restored, before);

    await browser.evalJs(`document.querySelector('[data-theme-val="light"]').click()`);
    await sleep(150);
    await browser.screenshot('09-tokens-light');
    assert.deepEqual(errs(), []);
  });

  /* ---------------- Installer / Updater / Uninstaller pages ---------------- */
  await runTest('Installer defaults use E sandbox path and separate software vs FFmpeg progress bands', async () => {
    const errs = await browser.navigate('install.html', { w: 1366, h: 820 }, '', '!!window.__VA_INSTALLER__');
    const def = await browser.evalJs(`({
      dir: document.getElementById('install-dir-input').value,
      desktop: document.getElementById('opt-desktop').checked,
      ffmpeg: document.getElementById('opt-ffmpeg').checked,
    })`);
    assert.ok(def.dir.startsWith('E:\\Workbuddy Projects\\.sandbox\\'));
    assert.ok(!def.dir.startsWith('C:\\'));
    assert.equal(def.desktop, true);
    assert.equal(def.ffmpeg, true);

    // Light options snapshot.
    await browser.evalJs(`document.querySelector('[data-inst-theme="light"]').click()`);
    await sleep(80);
    await browser.screenshot('11-install-options-light', '#inst-window');

    // Frozen dual-progress dark snapshot.
    await browser.evalJs(`document.querySelector('[data-inst-theme="dark"]').click()`);
    await browser.evalJs(`window.__VA_INSTALLER__.showSnapshot('dual-progress')`);
    await sleep(80);
    const dual = await browser.evalJs(`({
      bands: document.querySelectorAll('.progress-band').length,
      text: document.getElementById('inst-body').innerText,
    })`);
    assert.ok(dual.bands === 2);
    assert.ok(dual.text.includes('100%') && dual.text.includes('42.8%'));
    await browser.screenshot('10-install-dual-progress-dark', '#inst-window');

    // Failure snapshot.
    await browser.evalJs(`window.__VA_INSTALLER__.showSnapshot('ffmpeg-fail')`);
    await sleep(80);
    const failText = await browser.evalJs(`document.getElementById('inst-body').innerText`);
    assert.ok(failText.includes('SHA256 校验失败') && failText.includes('绝不会被解压'));
    await browser.screenshot('12-install-ffmpeg-fail-dark', '#inst-window');

    // Live install: software progresses faster than FFmpeg; FFmpeg can be cancelled independently.
    await browser.evalJs(`window.__VA_INSTALLER__.showSnapshot('options'); document.getElementById('btn-start-setup').click()`);
    await sleep(700);
    const prog = await browser.evalJs(`({ i: window.__VA_INSTALLER__.st.installPct, f: window.__VA_INSTALLER__.st.ffmpegPct })`);
    assert.ok(prog.i > prog.f && prog.f > 0, `software and FFmpeg progress must advance independently, got ${prog.i} vs ${prog.f}`);
    await browser.evalJs(`document.getElementById('btn-cancel-ff-only').click()`);
    assert.equal(await browser.evalJs(`window.__VA_INSTALLER__.st.ffmpegCancelled`), true);
    const i1 = await browser.evalJs(`window.__VA_INSTALLER__.st.installPct`);
    await sleep(300);
    const i2 = await browser.evalJs(`window.__VA_INSTALLER__.st.installPct`);
    assert.ok(i2 > i1, 'software install must continue after FFmpeg-only cancellation');
    await browser.evalJs(`window.__VA_INSTALLER__.showSnapshot('done')`);
    await sleep(80);
    const doneRowDisplay = await browser.evalJs(`getComputedStyle(document.querySelector('#inst-body .ledger-row')).display`);
    assert.equal(doneRowDisplay, 'flex', 'installer inherits shared .ledger-row flex layout from components.css');
    await browser.screenshot('18-install-done-dark', '#inst-window');
    await browser.evalJs(`window.__VA_INSTALLER__.showSnapshot('options')`);
    assert.deepEqual(errs(), []);
  });

  await runTest('Updater & repair scenes preserve configs on failure and separate FFmpeg updates', async () => {
    const errs = await browser.navigate('update.html', { w: 1366, h: 820 }, '', '!!window.__VA_INSTALLER__');
    const notesText = await browser.evalJs(`document.getElementById('inst-body').innerText`);
    assert.ok(notesText.includes('v0.1.0') && notesText.includes('v0.2.0'));
    await browser.screenshot('13-update-notes-dark', '#inst-window');

    await browser.evalJs(`window.__VA_INSTALLER__.render('failed')`);
    await browser.evalJs(`document.querySelector('[data-inst-theme="light"]').click()`);
    await sleep(80);
    const failText = await browser.evalJs(`document.getElementById('inst-body').innerText`);
    assert.ok(failText.includes('未受影响') && failText.includes('settings.json'));
    await browser.screenshot('14-update-fail-light', '#inst-window');

    await browser.evalJs(`window.__VA_INSTALLER__.render('repair')`);
    const repairText = await browser.evalJs(`document.getElementById('inst-body').innerText`);
    assert.ok(repairText.includes('修复 Video Analyzer') && repairText.includes('不在修复删除范围内'));
    assert.deepEqual(errs(), []);
  });

  await runTest('Uninstaller keeps protected data unchecked by default and enforces exact DELETE gate + safe focus', async () => {
    const errs = await browser.navigate('uninstall.html', { w: 1366, h: 820 }, '', '!!window.__VA_INSTALLER__');
    const def = await browser.evalJs(`(() => {
      const u = window.__VA_INSTALLER__;
      return { protectedChecked: u.items.filter(i => i.protected && i.checked).length, appChecked: u.items[0].checked, summary: document.getElementById('u-summary').textContent };
    })()`);
    assert.equal(def.protectedChecked, 0);
    assert.equal(def.appChecked, true);
    assert.ok(def.summary.includes('个人数据与 FFmpeg 保持保留'));
    await browser.screenshot('15-uninstall-retention-dark', '#inst-window');

    // Screenshot of confirm dialog with protected categories selected.
    await browser.evalJs(`window.__VA_INSTALLER__.showSnapshot('confirm')`);
    await sleep(150);
    assert.equal(await browser.evalJs(`document.getElementById('btn-confirm-delete').disabled`), true);
    const focusedLabel = await browser.evalJs(`document.activeElement ? document.activeElement.textContent.trim() : ''`);
    assert.ok(focusedLabel.includes('取消'), `safe default focus expected on Cancel, got: ${focusedLabel}`);
    await browser.screenshot('16-uninstall-confirm-dark', '#modal-uninstall-confirm .va-modal');

    // Disabled danger button must be neutral, turning solid red only when unlocked by exact DELETE.
    const disabledBg = await browser.evalJs(`getComputedStyle(document.getElementById('btn-confirm-delete')).backgroundColor`);
    await browser.evalJs(`(() => { const i = document.getElementById('confirm-delete-input'); i.value = 'delete'; i.dispatchEvent(new Event('input')); })()`);
    assert.equal(await browser.evalJs(`document.getElementById('btn-confirm-delete').disabled`), true);
    await browser.evalJs(`(() => { const i = document.getElementById('confirm-delete-input'); i.value = 'DELETE'; i.dispatchEvent(new Event('input')); })()`);
    assert.equal(await browser.evalJs(`document.getElementById('btn-confirm-delete').disabled`), false);
    await sleep(150); // allow the 80ms background transition to finish
    const enabledBg = await browser.evalJs(`getComputedStyle(document.getElementById('btn-confirm-delete')).backgroundColor`);
    assert.notEqual(enabledBg, disabledBg, 'danger button turns red only when enabled');

    // Cancelling leaves state untouched (still page 0).
    await browser.evalJs(`document.querySelector('#modal-uninstall-confirm [data-close-modal]').click()`);
    assert.equal(await browser.evalJs(`window.__VA_INSTALLER__.st.page`), 0);

    // Done snapshot in light theme.
    await browser.evalJs(`document.querySelector('[data-inst-theme="light"]').click()`);
    await browser.evalJs(`window.__VA_INSTALLER__.showSnapshot('done')`);
    await sleep(80);
    const doneText = await browser.evalJs(`document.getElementById('inst-body').innerText`);
    assert.ok(doneText.includes('已保留'));
    assert.ok(await browser.evalJs(`!!document.getElementById('btn-uninstall-exit')`));
    await browser.screenshot('17-uninstall-done-light', '#inst-window');
    assert.deepEqual(errs(), []);
  });
} finally {
  browser.close();
}

const passed = results.filter((r) => r.pass).length;
const failed = results.filter((r) => !r.pass);
const report = { passed, failed: failed.length, results, screenshotsDir: SHOTS_DIR, timestamp: new Date().toISOString() };
fs.writeFileSync(path.join(SHOTS_DIR, 'e2e-report.json'), JSON.stringify(report, null, 2), 'utf8');
console.log(`\nE2E summary: ${passed}/${results.length} passed, ${failed.length} failed. Screenshots saved in ${SHOTS_DIR}`);
if (failed.length) process.exit(1);
