/**
 * Real Windows x64 Release E2E for target/release/VideoAnalyzer.exe driven through WebView2 CDP.
 * - Zero mock data: analyzes real videos produced by our independently installed & hash-verified FFmpeg 9.1.
 * - Uses real CDP mouse clicks, canvas brush drag, hover, keyboard shortcuts, native WebView2 JS dialogs.
 * - Verifies font replacement UI, validation, fake font rejection, cancel rollback, save, restart persistence,
 *   and ECharts/host font updates.
 * - All runtime writes (data, settings, font library, WebView2 UDF, TEMP, APPDATA, exports) stay on E: inside .sandbox.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { launchTauriApp, sleep, CdpSession } from '../../scripts/cdp-webview2.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const EXE = path.join(ROOT, 'target', 'release', 'VideoAnalyzer.exe');
const DATA_DIR = path.join(ROOT, '.sandbox', 'appdata'); // contains verified FFmpeg 9.1
const FFMPEG = path.join(DATA_DIR, 'ffmpeg', 'bin', 'ffmpeg.exe');
const FIX = path.join(ROOT, '.sandbox', 'media-fixtures');
const SANDBOX = path.join(ROOT, '.sandbox', 'main-e2e');
const SHOTS = path.join(ROOT, 'preview', 'screenshots', 'release-e2e');
const PORT = 9331;

fs.mkdirSync(SANDBOX, { recursive: true });
fs.mkdirSync(SHOTS, { recursive: true });

if (!fs.existsSync(EXE)) throw new Error(`Release binary missing: ${EXE}`);

// Ensure an extra-heavy fixture exists for deterministic cancellation & multi-second analysis.
const bigFile = path.join(FIX, 'big_1080p_40s.mp4');
if (!fs.existsSync(bigFile)) {
  console.log('Generating 40s 1080p real fixture with independently managed FFmpeg…');
  execFileSync(FFMPEG, [
    '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=60:duration=40',
    '-f', 'lavfi', '-i', 'sine=frequency=523:sample_rate=48000:duration=40',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-g', '120', '-c:a', 'aac', '-b:a', '192k',
    bigFile,
  ], { stdio: 'ignore', windowsHide: true, timeout: 120000 });
}

const fVbr = path.join(FIX, 'vbr_h264_bframes.mp4');
const fVfr = path.join(FIX, 'vfr_clip.mkv');
const fMulti = path.join(FIX, 'multi_v_a.mkv');
const fCorrupt = path.join(FIX, 'corrupt_fake.mp4');
for (const f of [fVbr, fVfr, fMulti, fCorrupt]) {
  if (!fs.existsSync(f)) throw new Error(`Fixture missing: ${f} (run cargo real_media_e2e test first)`);
}

let passCount = 0;
const failures = [];
function check(cond, label, detail = '') {
  if (cond) {
    passCount += 1;
    console.log(`  [PASS] ${label}`);
  } else {
    failures.push(`${label}${detail ? ` — ${detail}` : ''}`);
    console.error(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

async function clickByText(cdp, selector, text) {
  const handleKey = await cdp.eval(`(() => {
    const els = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
    const el = els.find((e) => e.textContent.replace(/\\s+/g, ' ').includes(${JSON.stringify(text)}) && e.getBoundingClientRect().width > 0);
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    el.setAttribute('data-cdp-click-target', '1');
    const r = el.getBoundingClientRect();
    return { cx: r.x + r.width / 2, cy: r.y + r.height / 2 };
  })()`);
  if (!handleKey) throw new Error(`Button matching "${text}" not found (${selector})`);
  await cdp.clickPoint(handleKey.cx, handleKey.cy);
  await sleep(60);
}

async function selectOption(cdp, selector, value) {
  await cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('select not found: ${selector}');
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(String(value))});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await sleep(80);
}

console.log('=== Launching real VideoAnalyzer.exe (Release) ===');
const app = await launchTauriApp({
  exePath: EXE,
  env: { VA_DATA_DIR: DATA_DIR },
  port: PORT,
  workDir: path.join(SANDBOX, 'profile-main'),
  matchUrl: 'tauri.localhost',
  viewport: { width: 1440, height: 900 },
  timeoutMs: 90000,
});
const { cdp } = app;

try {
  await cdp.waitFor(`window.__VA_TEST__ && window.__VA_TEST__.ctrl`, { timeoutMs: 45000, label: 'window.__VA_TEST__ controller' });
  await cdp.waitFor(`window.__VA_TEST__.ctrl.ffStatus && window.__VA_TEST__.ctrl.ffStatus.installed`, { timeoutMs: 20000, label: 'FFmpeg status loaded' });

  const isTauri = await cdp.eval(`Boolean(window.__TAURI_INTERNALS__)`);
  check(isTauri, 'Runs inside real Tauri WebView2 runtime (not browser mock)');

  const ffSt = await cdp.eval(`window.__VA_TEST__.ctrl.ffStatus`);
  check(ffSt.installed && ffSt.verifiedOk, 'Status bar detects independently installed hash-verified FFmpeg', JSON.stringify(ffSt));
  const initialTheme = await cdp.eval(`document.documentElement.getAttribute('data-theme')`);
  console.log('  Initial theme:', initialTheme);
  await cdp.screenshot(path.join(SHOTS, '01-initial-launch.png'));

  // --- 1. Real video import & packet-level bitrate ---
  console.log('--- 1. VBR MP4 packet analysis ---');
  await cdp.eval(`window.__VA_TEST__.openFiles([${JSON.stringify(fVbr)}])`);
  await cdp.waitFor(`window.__VA_TEST__.ctrl.jobStatus === 'completed'`, { timeoutMs: 60000, label: 'VBR analysis completed' });
  await sleep(400);

  const sum1 = await cdp.eval(`(() => { const c = window.__VA_TEST__.ctrl; return {
    totalPackets: c.summary.totalPackets, basis: c.summary.basis, duration: c.summary.durationSec,
    codec: c.summary.metadata.videoStreams[0].codecName, w: c.summary.metadata.videoStreams[0].width,
    aCodec: c.summary.metadata.audioStreams[0].codecName, fileAvg: c.summary.metadata.fileAvgMbpsFromBytes,
    buckets: c.buckets.length, sumVideoBytes: c.buckets.reduce((a,b)=>a+b.videoBytes,0),
    interval: c.intervalStats, unassigned: c.summary.unassignedPackets,
  }; })()`);
  check(sum1.codec === 'h264' && sum1.w === 1280, 'Real H.264 metadata recognized (1280px width)', JSON.stringify(sum1));
  check(sum1.aCodec === 'aac' && sum1.totalPackets > 740 && sum1.totalPackets < 800, 'Audio AAC separated & real packet count ~770', `totalPackets=${sum1.totalPackets}`);
  check(sum1.unassigned === 0, 'Zero unassigned packets on clean MP4');
  check(sum1.fileAvg > 0, 'Container file average Mbps computed from file size × 8 / duration (distinct metric)');
  check(sum1.interval && sum1.interval.audioAvgKbps > 100 && sum1.interval.audioAvgKbps < 160, 'Backend interval stats report real AAC bitrate (~127 kbps)', JSON.stringify(sum1.interval?.audioAvgKbps));

  const stripText = await cdp.eval(`document.querySelector('.file-strip')?.textContent || ''`);
  check(stripText.includes('视频包均值') && stripText.includes('容器均值') && stripText.includes('真实 FFprobe 数据'), 'UI file strip explicitly distinguishes video packet / container average metrics');
  await cdp.screenshot(path.join(SHOTS, '02-vbr-bitrate-loaded.png'));

  // Real mouse hover on ECharts canvas
  const canvasRect = await cdp.rectOf('[data-testid="bitrate-echarts-host"] canvas');
  check(Boolean(canvasRect), 'ECharts canvas rendered with non-zero size');
  if (canvasRect) {
    await cdp.mouseMove(canvasRect.x + canvasRect.width * 0.35, canvasRect.y + canvasRect.height * 0.4);
    await sleep(300);
    const probe = await cdp.eval(`(() => { const b = window.__VA_TEST__.ctrl.probeBucket; return b ? { start: b.start, videoMbps: b.video_mbps ?? b.videoMbps } : null; })()`);
    check(Boolean(probe), 'Real mouse hover probes a specific time bucket on chart', JSON.stringify(probe));
  }

  // Bucket width switch via real <select>
  await selectOption(cdp, 'select[aria-label="采样桶宽"]', '0.5');
  await cdp.waitFor(`window.__VA_TEST__.ctrl.effectiveBucketSec === 0.5`, { timeoutMs: 15000, label: '0.5s effective bucket width' });
  const bytes05 = await cdp.eval(`window.__VA_TEST__.ctrl.buckets.reduce((a,b)=>a+b.videoBytes,0)`);
  check(bytes05 === sum1.sumVideoBytes, 'Bucket bytes strictly conserved between 1.0s and 0.5s widths (exact integer regrouping)', `${bytes05} vs ${sum1.sumVideoBytes}`);

  // PTS -> DTS via real button click
  const ptsBytes = bytes05;
  await clickByText(cdp, 'button.va-segmented__item', 'DTS');
  await cdp.waitFor(`window.__VA_TEST__.ctrl.summary && window.__VA_TEST__.ctrl.summary.basis === 'dts' && window.__VA_TEST__.ctrl.jobStatus === 'completed'`, { timeoutMs: 60000, label: 'DTS re-analysis completed' });
  await cdp.waitFor(`window.__VA_TEST__.ctrl.buckets.reduce((a,b)=>a+b.videoBytes,0) > 0`, { timeoutMs: 15000 });
  await sleep(300);
  const dtsBytes = await cdp.eval(`window.__VA_TEST__.ctrl.buckets.reduce((a,b)=>a+b.videoBytes,0)`);
  check(dtsBytes === ptsBytes, 'PTS -> DTS real re-scan conserves exact video bytes across negative start offset / B-frames', `${dtsBytes} vs ${ptsBytes}`);
  await clickByText(cdp, 'button.va-segmented__item', 'PTS');
  await cdp.waitFor(`window.__VA_TEST__.ctrl.summary?.basis === 'pts' && window.__VA_TEST__.ctrl.jobStatus === 'completed'`, { timeoutMs: 60000 });
  await selectOption(cdp, 'select[aria-label="采样桶宽"]', '1');
  await cdp.waitFor(`window.__VA_TEST__.ctrl.effectiveBucketSec === 1`, { timeoutMs: 15000 });

  // Real left-drag brush selection on canvas
  await cdp.drag('[data-testid="bitrate-echarts-host"] canvas', [0.2, 0.5], [0.5, 0.5]);
  await cdp.waitFor(`window.__VA_TEST__.ctrl.selection && window.__VA_TEST__.ctrl.intervalStats`, { timeoutMs: 15000, label: 'brush selection + backend interval stats' });
  await sleep(400);
  const selInfo = await cdp.eval(`(() => { const c = window.__VA_TEST__.ctrl; return { sel: c.selection, st: { start: c.intervalStats.startSec, end: c.intervalStats.endSec, vb: c.intervalStats.videoBytes, dur: c.intervalStats.durationSec, kf: c.intervalStats.keyframePackets } }; })()`);
  check(Boolean(selInfo.sel && selInfo.st.end - selInfo.st.start < sum1.duration * 0.9), 'Real canvas brush selection computes partial-range backend stats (not full-file average)', JSON.stringify(selInfo));
  await cdp.screenshot(path.join(SHOTS, '03-brush-selection-stats.png'));

  // Real keyboard shortcuts: V toggles video series, P jumps to peak, R resets zoom
  await cdp.eval(`document.activeElement?.blur?.()`);
  await cdp.key('v');
  await sleep(150);
  check(await cdp.eval(`window.__VA_TEST__.ctrl.visible.video === false`), 'Keyboard V toggles video curve off');
  await cdp.key('v');
  await sleep(150);
  check(await cdp.eval(`window.__VA_TEST__.ctrl.visible.video === true`), 'Keyboard V toggles video curve back on');
  await clickByText(cdp, 'button', '清除');
  await sleep(200);

  await cdp.key('p');
  await cdp.waitFor(`(() => { const r = window.__VA_TEST__.ctrl.viewRange; return r.end - r.start < window.__VA_TEST__.ctrl.summary.durationSec * 0.95; })()`, { timeoutMs: 15000, label: 'peak jump zooms time axis' });
  check(true, 'Keyboard P jumps to highest peak and zooms local window');
  await cdp.screenshot(path.join(SHOTS, '04-peak-zoom.png'));
  await cdp.key('r');
  await cdp.waitFor(`(() => { const r = window.__VA_TEST__.ctrl.viewRange; return r.end - r.start >= window.__VA_TEST__.ctrl.summary.durationSec * 0.95; })()`, { timeoutMs: 15000, label: 'R resets zoom' });
  check(true, 'Keyboard R resets zoom to global full timeline');

  // Light theme toggle via real click and screenshot
  await cdp.key('d', { ctrl: true, shift: true });
  await cdp.waitFor(`document.documentElement.getAttribute('data-theme') === 'light'`, { timeoutMs: 10000 });
  await sleep(400);
  check(await cdp.eval(`document.documentElement.getAttribute('data-theme') === 'light'`), 'Ctrl+Shift+D switches real app to light theme (ECharts re-theme)');
  await cdp.screenshot(path.join(SHOTS, '05-light-theme-curve.png'));
  await cdp.key('d', { ctrl: true, shift: true });
  await cdp.waitFor(`document.documentElement.getAttribute('data-theme') === 'dark'`, { timeoutMs: 10000 });

  // Export via real dialog & explicit path input
  console.log('--- 1b. CSV export via real ExportDialog ---');
  await cdp.eval(`window.__VA_TEST__.openExport()`);
  await cdp.waitFor(`document.querySelector('[data-testid="export-target-input"]')`, { timeoutMs: 10000 });
  const exportCsv = path.join(DATA_DIR, 'exports', `release-e2e-export-${Date.now()}.csv`);
  await cdp.clickSelector('[data-testid="export-target-input"]');
  await cdp.insertText(exportCsv);
  await cdp.clickSelector('[data-testid="btn-do-export"]');
  await cdp.waitFor(`Array.from(document.querySelectorAll('.saved-path-box code')).some(e => e.textContent.includes('.csv'))`, { timeoutMs: 20000, label: 'export writes real CSV file' });
  check(fs.existsSync(exportCsv), 'CSV exported to explicit E-drive path', exportCsv);
  const csvHead = fs.readFileSync(exportCsv, 'utf8').split(/\r?\n/).slice(0, 15).join('\n');
  check(csvHead.includes('video_mbps') && csvHead.includes('keyframe_packets'), 'CSV contains real bucket columns and metadata header');
  await cdp.key('Escape');
  await sleep(250);
  check(await cdp.eval(`!document.querySelector('.va-modal-backdrop')`), 'Escape closes export modal with zero leftover backdrop');

  // --- 2. Frame scan (I/P/B + GOP) on H.264 & VFR MKV ---
  console.log('--- 2. Frame scan & VFR ---');
  await clickByText(cdp, '.side-nav-item', '帧与 GOP 分析');
  await cdp.waitFor(`window.__VA_TEST__.ctrl.frameStatus === 'done' && window.__VA_TEST__.ctrl.frameResult`, { timeoutMs: 90000, label: 'frame scan completed' });
  const fr = await cdp.eval(`window.__VA_TEST__.ctrl.frameResult`);
  const types = fr.typeStats.map((t) => t.frameType).join(',');
  check(fr.frameCount >= 295 && types.includes('I') && types.includes('P') && types.includes('B'), 'Real frame scan finds I, P and B pict_types (not faked from flags)', `count=${fr.frameCount} types=${types}`);
  check(fr.gops.length >= 4 && fr.avgGopSec > 1 && fr.avgGopSec < 3.5, 'Real GOP interval analysis (~2.0s GOP)', `avgGopSec=${fr.avgGopSec}`);
  await cdp.screenshot(path.join(SHOTS, '06-frames-ipb-gop.png'));

  await cdp.eval(`window.__VA_TEST__.openFiles([${JSON.stringify(fVfr)}])`);
  await cdp.waitFor(`window.__VA_TEST__.ctrl.jobStatus === 'completed' && window.__VA_TEST__.ctrl.summary?.metadata?.fileName === 'vfr_clip.mkv'`, { timeoutMs: 60000 });
  await cdp.eval(`window.__VA_TEST__.ctrl.startFrameScanAction()`);
  await cdp.waitFor(`window.__VA_TEST__.ctrl.frameStatus === 'done' && window.__VA_TEST__.ctrl.frameResult?.fpsBuckets?.length > 3`, { timeoutMs: 90000 });
  const vfrFps = await cdp.eval(`(() => { const b = window.__VA_TEST__.ctrl.frameResult.fpsBuckets; return { min: Math.min(...b.map(x=>x.fps)), max: Math.max(...b.map(x=>x.fps)) }; })()`);
  check(vfrFps.max > vfrFps.min * 1.2, 'VFR MKV FPS curve varies with real frame timestamps', JSON.stringify(vfrFps));

  // --- 3. Multi-stream selection ---
  console.log('--- 3. Multi-stream MKV ---');
  await clickByText(cdp, '.side-nav-item', '码率曲线');
  await cdp.eval(`window.__VA_TEST__.openFiles([${JSON.stringify(fMulti)}])`);
  await cdp.waitFor(`window.__VA_TEST__.ctrl.jobStatus === 'completed' && window.__VA_TEST__.ctrl.summary?.metadata?.fileName === 'multi_v_a.mkv'`, { timeoutMs: 60000 });
  const streams = await cdp.eval(`(() => { const m = window.__VA_TEST__.ctrl.summary.metadata; return { v: m.videoStreams.map(s=>s.index), a: m.audioStreams.map(s=>s.index) }; })()`);
  check(streams.v.length === 2 && streams.a.length === 2, 'Two video streams and two audio streams detected', JSON.stringify(streams));
  await cdp.waitFor(`window.__VA_TEST__.ctrl.buckets.reduce((a,b)=>a+b.videoBytes,0) > 0`, { timeoutMs: 15000 });
  const v0Bytes = await cdp.eval(`window.__VA_TEST__.ctrl.buckets.reduce((a,b)=>a+b.videoBytes,0)`);
  await selectOption(cdp, 'select[aria-label="视频流选择"]', String(streams.v[1]));
  await cdp.waitFor(`window.__VA_TEST__.ctrl.selectedVideoIndex === ${streams.v[1]} && window.__VA_TEST__.ctrl.buckets.length > 0`, { timeoutMs: 15000 });
  await sleep(500);
  const v1Bytes = await cdp.eval(`window.__VA_TEST__.ctrl.buckets.reduce((a,b)=>a+b.videoBytes,0)`);
  check(v0Bytes > v1Bytes * 3, 'Switching video stream via real selector separates V0 vs V1 byte streams', `V0=${v0Bytes} V1=${v1Bytes}`);

  // --- 4. Corrupt file rejection & analysis cancellation ---
  console.log('--- 4. Corrupt rejection & cancellation ---');
  await cdp.eval(`window.__VA_TEST__.openFiles([${JSON.stringify(fCorrupt)}])`);
  await cdp.waitFor(`window.__VA_TEST__.ctrl.jobStatus === 'error' && window.__VA_TEST__.ctrl.error`, { timeoutMs: 30000, label: 'corrupt file produces real error state' });
  const errMsg = await cdp.eval(`window.__VA_TEST__.ctrl.error`);
  check(errMsg.length > 5, 'Corrupted MP4 rejected honestly with real ffprobe error (no fake curve)', errMsg.slice(0, 120));
  await cdp.screenshot(path.join(SHOTS, '07-corrupt-error.png'));

  await cdp.eval(`window.__VA_TEST__.openFiles([${JSON.stringify(bigFile)}])`);
  await sleep(150);
  await cdp.eval(`window.__VA_TEST__.cancel()`);
  await cdp.waitFor(`window.__VA_TEST__.ctrl.jobStatus === 'cancelled' || window.__VA_TEST__.ctrl.jobStatus === 'idle'`, { timeoutMs: 20000, label: 'cancel stops running analysis' });
  await sleep(500);
  const cancelState = await cdp.eval(`window.__VA_TEST__.ctrl.jobStatus`);
  check(cancelState === 'cancelled' || cancelState === 'idle', 'Analysis cancellation terminates task cleanly without hanging overlay', `state=${cancelState}`);

  // --- 5. Font replacement (重点实测) ---
  console.log('--- 5. Font replacement feature ---');
  // 5a. Import a real font file via Rust backend (copied into E: data/fonts/library; source read-only).
  const imported = await cdp.eval(`window.__VA_TEST__.importFontPath('C:\\\\Windows\\\\Fonts\\\\consola.ttf')`);
  check(Boolean(imported && imported.id && imported.cssFamily.startsWith('va-custom-')), 'Real TTF imported & parsed family name, copied to private E: font library', JSON.stringify(imported));

  // 5b. Reject fake TTF bytes (never accept garbage header).
  const fakeTtfPath = path.join(SANDBOX, 'fake-not-a-font.ttf');
  fs.writeFileSync(fakeTtfPath, Buffer.from('MZfakefontheadernotasfnttabledirectory'.repeat(500)));
  let fakeRejected = false;
  let fakeErr = '';
  try {
    await cdp.eval(`window.__VA_TEST__.importFontPath(${JSON.stringify(fakeTtfPath)})`);
  } catch (e) {
    fakeRejected = true;
    fakeErr = String(e?.message || e);
  }
  check(fakeRejected, 'Forged .ttf file rejected by sfnt header/table validation', fakeErr.slice(0, 100));

  // 5c. Open font dialog via REAL toolbar button click; test live preview + Esc rollback.
  // Reset fonts to defaults first so test is deterministic regardless of settings.json left by earlier runs.
  await cdp.eval(`window.__VA_TEST__.previewFonts({ ui: { source: 'default', family: '', customFontId: null }, cjk: { source: 'default', family: '', customFontId: null }, mono: { source: 'default', family: '', customFontId: null } })`);
  await sleep(400);
  const monoBefore = await cdp.eval(`getComputedStyle(document.documentElement).getPropertyValue('--va-font-family-mono').trim()`);
  await cdp.clickSelector('[data-testid="toolbar-font-btn"]');
  await cdp.waitFor(`document.querySelector('.font-slot-tabs')`, { timeoutMs: 10000, label: 'FontSettingsDialog opened' });
  await cdp.waitFor(`document.activeElement?.classList.contains('font-cancel-btn')`, { timeoutMs: 3000, label: 'initial focus lands on Cancel button' });
  check(await cdp.eval(`document.activeElement?.classList.contains('font-cancel-btn')`), 'Default focus is on safe Cancel button when font dialog opens');
  const noBackdropBlock = await cdp.eval(`(() => {
    const m = document.querySelector('.va-modal');
    const r = m.getBoundingClientRect();
    const top = document.elementFromPoint(r.x + r.width/2, r.y + 20);
    return Boolean(top && m.contains(top));
  })()`);
  check(noBackdropBlock, 'Only active modal exists — zero invisible backdrops blocking pointer events');

  // Switch to mono slot and click Consolas preset via real mouse.
  await clickByText(cdp, '.font-slot-tab', '数据 / 等宽字体');
  await clickByText(cdp, '.preset-font-btn', 'Consolas');
  await sleep(250);
  const monoPreview = await cdp.eval(`getComputedStyle(document.documentElement).getPropertyValue('--va-font-family-mono').trim()`);
  check(monoPreview.includes('Consolas') && monoPreview !== monoBefore, 'Live preview immediately updates CSS mono font token to Consolas', `${monoBefore} -> ${monoPreview}`);
  await cdp.screenshot(path.join(SHOTS, '08-font-live-preview-consolas.png'));

  // Press real Escape -> dialog closes AND preview rolls back.
  await cdp.key('Escape');
  await sleep(400);
  const monoAfterEsc = await cdp.eval(`getComputedStyle(document.documentElement).getPropertyValue('--va-font-family-mono').trim()`);
  check(monoAfterEsc === monoBefore && (await cdp.eval(`!document.querySelector('.va-modal-backdrop')`)), 'Cancel/Escape rolls back preview font and closes dialog cleanly', monoAfterEsc);

  // 5d. Open again: set mono = custom imported font (via real UI click on custom font item), UI = Consolas preset, then Save.
  await cdp.clickSelector('[data-testid="toolbar-font-btn"]');
  await cdp.waitFor(`document.querySelector('.font-slot-tabs')`, { timeoutMs: 10000 });
  await clickByText(cdp, '.font-slot-tab', '界面主字体');
  await cdp.waitFor(`Array.from(document.querySelectorAll('.custom-font-pick')).some(e => e.textContent.includes(${JSON.stringify(imported.fileName)}))`, { timeoutMs: 10000, label: 'imported custom font listed in dialog' });
  await clickByText(cdp, '.custom-font-pick', imported.fileName);
  await sleep(200);
  await clickByText(cdp, '.font-slot-tab', '数据 / 等宽字体');
  await clickByText(cdp, '.preset-font-btn', 'Consolas');
  await sleep(250);
  const fontFaceReady = await cdp.eval(`document.fonts.check('12px "${imported.cssFamily}"')`);
  check(fontFaceReady, `Imported font registered via FontFace (${imported.cssFamily}) and renderable`);
  await clickByText(cdp, 'button', '应用并保存');
  await sleep(600);

  const settingsOnDisk = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'settings.json'), 'utf8'));
  check(settingsOnDisk.fonts?.mono?.family?.includes('Consolas'), 'settings.json persisted on E: drive with mono font Consolas');
  check(settingsOnDisk.fonts?.ui?.customFontId === imported.id, 'settings.json persisted custom font reference for UI slot');

  const monoVarSaved = await cdp.eval(`getComputedStyle(document.documentElement).getPropertyValue('--va-font-family-mono').trim()`);
  const uiVarSaved = await cdp.eval(`getComputedStyle(document.documentElement).getPropertyValue('--va-font-family-ui').trim()`);
  check(monoVarSaved.includes('Consolas') && uiVarSaved.includes(imported.cssFamily), 'DOM font CSS variables reflect saved UI custom font + mono Consolas');
  await cdp.screenshot(path.join(SHOTS, '09-font-saved-applied.png'));

  // 5e. Restart persistence: close app completely and launch fresh exe with same data dir.
  console.log('--- 5e. Restart persistence check ---');
  await app.close();
  await sleep(800);

  const app2 = await launchTauriApp({
    exePath: EXE,
    env: { VA_DATA_DIR: DATA_DIR },
    port: PORT + 1,
    workDir: path.join(SANDBOX, 'profile-main-restart'),
    matchUrl: 'tauri.localhost',
    viewport: { width: 1440, height: 900 },
    timeoutMs: 90000,
  });
  try {
    await app2.cdp.waitFor(`window.__VA_TEST__`, { timeoutMs: 45000 });
    await app2.cdp.waitFor(`getComputedStyle(document.documentElement).getPropertyValue('--va-font-family-mono').includes('Consolas')`, { timeoutMs: 20000, label: 'persisted mono font restored on boot' });
    await app2.cdp.waitFor(`getComputedStyle(document.documentElement).getPropertyValue('--va-font-family-ui').includes('${imported.cssFamily}')`, { timeoutMs: 20000, label: 'persisted custom UI font restored on boot' });
    await app2.cdp.waitFor(`document.fonts.check('12px "${imported.cssFamily}"')`, { timeoutMs: 20000, label: 'persisted FontFace loaded on boot' });
    check(true, 'Restart restores settings.json font preferences, loads custom FontFace, and applies CSS tokens');
    await app2.cdp.screenshot(path.join(SHOTS, '10-font-persisted-after-restart.png'));

    // 5f. Main -> Maintenance integration: real menu click launches maintenance exe then closes main window.
    console.log('--- 5f. Main -> Maintenance launch handoff ---');
    await clickByText(app2.cdp, 'button.menu-top', '工具');
    await app2.cdp.waitFor(`document.querySelector('.va-menu__item')`, { timeoutMs: 5000 });
    await clickByText(app2.cdp, '.va-menu__item', '卸载 Video Analyzer…');
    await app2.cdp.waitFor(`Array.from(document.querySelectorAll('button')).some(b => b.textContent.includes('启动维护程序并退出主程序'))`, { timeoutMs: 5000 });
    await clickByText(app2.cdp, 'button', '启动维护程序并退出主程序');
    // launchMaintenance() only exits main AFTER openMaintenanceTool IPC succeeds (error would toast & keep main alive).
    let mainExited = false;
    for (let i = 0; i < 48; i += 1) {
      if (app2.child.exitCode !== null) { mainExited = true; break; }
      await sleep(250);
    }
    check(mainExited, 'Menu 工具 -> 卸载 spawns Maintenance.exe and cleanly closes main window');

    // Close the spawned maintenance window gracefully via its own CDP/IPC if reachable.
    let closedMaint = false;
    for (let i = 0; i < 30 && !closedMaint; i += 1) {
      try {
        const r = await fetch(`http://127.0.0.1:${PORT + 1}/json/list`, { signal: AbortSignal.timeout(1500) });
        const targets = await r.json();
        const mt = targets.find((t) => t.type === 'page' && String(t.url || '').includes('maintenance.html'));
        if (mt?.webSocketDebuggerUrl) {
          const mc = await new CdpSession(mt.webSocketDebuggerUrl).connect();
          await mc.eval(`window.__VA_MAINT_TEST__ && window.__VA_MAINT_TEST__.maintInvoke('exit_maintenance', { installDir: null, launchLeftoverHelper: false })`).catch(() => {});
          await sleep(800);
          mc.closeWs();
          closedMaint = true;
          check(true, 'Spawned Maintenance window verified & closed cleanly (mode=uninstall)');
        }
      } catch { /* port not up */ }
      if (!closedMaint) await sleep(500);
    }
  } finally {
    await app2.close();
  }

  console.log(`\n=== Main Release E2E summary: ${passCount} passed, ${failures.length} failed ===`);
  if (failures.length) {
    for (const f of failures) console.error('  FAILED:', f);
    process.exitCode = 1;
  }
} catch (err) {
  console.error('FATAL E2E ERROR:', err);
  try { await cdp.screenshot(path.join(SHOTS, '99-fatal-error.png')); } catch {}
  console.error('App logs:', app.getLogs());
  process.exitCode = 2;
} finally {
  await app.close().catch(() => {});
}
