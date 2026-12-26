/**
 * Minimal dependency-free Chrome DevTools Protocol driver for Tauri WebView2 windows on Windows.
 * Launches a real exe with child-process-only environment overrides so all WebView2 caches, temp files,
 * and app data stay on E: inside our sandbox. Never touches system environment variables or registry.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    this.ws = null;
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('CDP WebSocket connect timeout')), 15000);
      this.ws.addEventListener('open', () => { clearTimeout(t); resolve(); }, { once: true });
      this.ws.addEventListener('error', (e) => { clearTimeout(t); reject(new Error(`CDP WebSocket error: ${e.message || 'error'}`)); }, { once: true });
    });
    this.ws.addEventListener('close', () => {
      for (const [id, p] of this.pending) {
        clearTimeout(p.timer);
        this.pending.delete(id);
        p.reject(new Error('CDP WebSocket closed unexpectedly'));
      }
    });
    this.ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(timer);
        if (msg.error) reject(new Error(`${msg.error.code}: ${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
        if (this.events.length > 2000) this.events.splice(0, 1000);
      }
    });
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('DOM.enable');
    return this;
  }

  send(method, params = {}, timeoutMs = 30000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression, timeoutMs = 30000) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      timeout: timeoutMs,
    }, timeoutMs + 5000);
    if (res.exceptionDetails) {
      const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'JS exception';
      throw new Error(`Runtime.evaluate failed: ${desc}\nExpr: ${expression.slice(0, 300)}`);
    }
    return res.result?.value;
  }

  async waitFor(predicateExpr, { timeoutMs = 30000, label = predicateExpr, intervalMs = 200 } = {}) {
    const start = Date.now();
    let lastErr = null;
    while (Date.now() - start < timeoutMs) {
      try {
        const ok = await this.eval(`Boolean(${predicateExpr})`);
        if (ok) return true;
      } catch (e) {
        lastErr = e;
      }
      await sleep(intervalMs);
    }
    throw new Error(`waitFor timed out (${timeoutMs}ms): ${label}${lastErr ? ` lastErr=${lastErr.message}` : ''}`);
  }

  async rectOf(selector) {
    return await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2, disabled: Boolean(el.disabled) };
    })()`);
  }

  async mouseMove(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
  }

  async clickPoint(x, y, button = 'left') {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
    const btnMask = button === 'middle' ? 4 : 1;
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons: btnMask, clickCount: 1 });
    await sleep(25);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: 0, clickCount: 1 });
  }

  async clickSelector(selector) {
    await this.waitFor(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return el && el.getBoundingClientRect().width > 0; })()`, { label: `visible ${selector}` });
    // Scroll into view if needed.
    await this.eval(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: 'center', inline: 'center' })`);
    await sleep(80);
    const r = await this.rectOf(selector);
    if (!r) throw new Error(`Element not found for click: ${selector}`);
    // Ensure no overlay intercepts the point unless it IS the element/descendant.
    const hit = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const top = document.elementFromPoint(${r.cx}, ${r.cy});
      return Boolean(el && top && (top === el || el.contains(top) || top.contains(el)));
    })()`);
    if (!hit) {
      const topInfo = await this.eval(`(() => { const t = document.elementFromPoint(${r.cx}, ${r.cy}); return t ? t.tagName + '.' + t.className : 'null'; })()`);
      throw new Error(`Click on ${selector} blocked by overlay (${topInfo}) at (${r.cx.toFixed(1)}, ${r.cy.toFixed(1)})`);
    }
    await this.clickPoint(r.cx, r.cy);
  }

  async drag(selector, fromRel, toRel) {
    const r = await this.rectOf(selector);
    if (!r) throw new Error(`Drag target missing: ${selector}`);
    const x1 = r.x + r.width * fromRel[0];
    const y1 = r.y + r.height * fromRel[1];
    const x2 = r.x + r.width * toRel[0];
    const y2 = r.y + r.height * toRel[1];
    await this.mouseMove(x1, y1);
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', buttons: 1, clickCount: 1 });
    const steps = 12;
    for (let i = 1; i <= steps; i += 1) {
      await this.mouseMove(x1 + (x2 - x1) * (i / steps), y1 + (y2 - y1) * (i / steps));
      await sleep(20);
    }
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', buttons: 0, clickCount: 1 });
  }

  async key(key, { ctrl = false, shift = false, alt = false } = {}) {
    const modifiers = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (shift ? 8 : 0);
    let vk = 0;
    if (key === 'Escape') vk = 27;
    else if (key === 'Enter') vk = 13;
    else if (key === 'Space') vk = 32;
    else if (key === 'Tab') vk = 9;
    else if (key.length === 1) vk = key.toUpperCase().charCodeAt(0);
    const code = key === ' ' ? 'Space' : key.length === 1 ? `Key${key.toUpperCase()}` : key;
    const base = { key: key === 'Space' ? ' ' : key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
    await this.send('Input.dispatchKeyEvent', { type: ctrl || alt ? 'rawKeyDown' : 'keyDown', text: !ctrl && !alt && key.length === 1 ? key : undefined, ...base });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  async insertText(text) {
    await this.send('Input.insertText', { text });
  }

  async screenshot(outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const res = await this.send('Page.captureScreenshot', { format: 'png', fromSurface: true }, 20000);
    fs.writeFileSync(outPath, Buffer.from(res.data, 'base64'));
    return outPath;
  }

  closeWs() {
    try { if (this.ws) this.ws.close(); } catch { /* ignore */ }
  }
}

async function fetchTargets(port) {
  const r = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) });
  if (!r.ok) throw new Error(`CDP list status ${r.status}`);
  return r.json();
}

export async function launchTauriApp({ exePath, args = [], env = {}, port, workDir, matchUrl = '', timeoutMs = 90000, viewport = null }) {
  if (!workDir.toUpperCase().startsWith('E:\\') && !workDir.startsWith('/e/')) {
    throw new Error(`workDir must be on E: drive: ${workDir}`);
  }
  const udf = path.join(workDir, 'webview2-udf');
  const tmp = path.join(workDir, 'temp');
  const appdata = path.join(workDir, 'appdata');
  const localapp = path.join(workDir, 'localappdata');
  for (const d of [udf, tmp, appdata, localapp]) fs.mkdirSync(d, { recursive: true });

  const childEnv = {
    ...process.env,
    TEMP: tmp,
    TMP: tmp,
    APPDATA: appdata,
    LOCALAPPDATA: localapp,
    WEBVIEW2_USER_DATA_FOLDER: udf,
    // --no-sandbox/--disable-gpu-sandbox are required when launching WebView2 inside an outer job/container sandbox
    // that otherwise blocks nested Chromium integrity sandboxes from spawning renderer processes.
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--no-sandbox --disable-gpu-sandbox --remote-debugging-port=${port} --remote-allow-origins=* --no-first-run`,
    ...env,
  };

  const child = spawn(exePath, args, { env: childEnv, cwd: path.dirname(exePath), windowsHide: false, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdoutLog = '';
  let stderrLog = '';
  child.stdout?.on('data', (d) => { stdoutLog += d.toString(); });
  child.stderr?.on('data', (d) => { stderrLog += d.toString(); });
  child.on('exit', (code) => { child.exitCodeValue = code; });

  const start = Date.now();
  let pageTarget = null;
  let lastErr = null;
  while (Date.now() - start < timeoutMs) {
    if (child.exitCodeValue !== undefined && child.exitCodeValue !== null) {
      throw new Error(`Tauri app exited early (code=${child.exitCodeValue}) before CDP ready.\nstdout: ${stdoutLog.slice(0, 800)}\nstderr: ${stderrLog.slice(0, 800)}`);
    }
    try {
      const targets = await fetchTargets(port);
      const pages = targets.filter((t) => t.type === 'page' && String(t.url || '').length > 0 && !String(t.url || '').startsWith('devtools://'));
      pageTarget = pages.find((t) => matchUrl && String(t.url || '').includes(matchUrl)) || pages.find((t) => String(t.url || '').includes('tauri.localhost')) || (pages.length === 1 ? pages[0] : null);
      if (pageTarget?.webSocketDebuggerUrl) break;
    } catch (e) {
      lastErr = e;
    }
    await sleep(400);
  }
  if (!pageTarget?.webSocketDebuggerUrl) {
    child.kill();
    throw new Error(`CDP page target not found on port ${port} within ${timeoutMs}ms: ${lastErr?.message || ''}`);
  }

  const cdp = await new CdpSession(pageTarget.webSocketDebuggerUrl).connect();
  if (viewport) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: false }).catch(() => {});
  }

  return {
    child,
    cdp,
    getLogs: () => ({ stdout: stdoutLog, stderr: stderrLog }),
    async close({ killAfterMs = 8000 } = {}) {
      cdp.closeWs();
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 3000);
        await fetch(`http://127.0.0.1:${port}/json/version`, { signal: ctrl.signal }).then((r) => r.json()).catch(() => null);
        clearTimeout(t);
      } catch { /* ignore */ }
      // Prefer asking WebView2 browser process to close cleanly via a fresh CDP browser-level socket.
      try {
        const verR = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
        const ver = await verR.json();
        if (ver.webSocketDebuggerUrl) {
          await new Promise((resolve) => {
            const ws = new WebSocket(ver.webSocketDebuggerUrl);
            const done = () => { try { ws.close(); } catch {} resolve(); };
            const timer = setTimeout(done, 2500);
            ws.addEventListener('open', () => ws.send(JSON.stringify({ id: 1, method: 'Browser.close' })));
            ws.addEventListener('message', () => { clearTimeout(timer); done(); });
            ws.addEventListener('error', () => { clearTimeout(timer); done(); });
          });
        }
      } catch { /* ignore */ }

      const deadline = Date.now() + killAfterMs;
      while (Date.now() < deadline && (child.exitCode === null)) {
        await sleep(250);
      }
      if (child.exitCode === null) {
        try { child.kill(); } catch { /* ignore */ }
        await sleep(500);
      }
      return child.exitCode;
    },
  };
}
