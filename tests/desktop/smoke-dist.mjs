/**
 * Smoke-test an existing portable distribution folder (with FFmpeg already installed in its data/):
 * Verifies fixed VideoAnalyzer.exe recognizes local verified FFmpeg immediately (no download),
 * runs real analysis, and opens FFmpeg dialog showing ready state.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTauriApp, sleep } from '../../scripts/cdp-webview2.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST = process.argv[2] || path.join(ROOT, 'dist-release', 'VideoAnalyzer-0.1.0-win-x64');
const EXE = process.env.SMOKE_EXE || path.join(DIST, 'VideoAnalyzer.exe');
const DATA_ENV = process.env.SMOKE_DATA_DIR || undefined;
const FIXTURE = path.join(ROOT, '.sandbox', 'media-fixtures', 'vbr_h264_bframes.mp4');
const UDF_WORK = path.join(ROOT, '.sandbox', 'smoke-dist-wdr');
const SHOT = path.join(ROOT, 'preview', 'screenshots', 'release-e2e', '11-fixed-dist-ffmpeg-ready.png');

if (!fs.existsSync(EXE)) throw new Error(`Missing exe: ${EXE}`);

const app = await launchTauriApp({
  exePath: EXE,
  args: [],
  env: DATA_ENV ? { VA_DATA_DIR: DATA_ENV } : {},
  port: 9445,
  workDir: UDF_WORK,
  matchUrl: 'tauri.localhost',
  viewport: { width: 1440, height: 900 },
  timeoutMs: 90000,
});

try {
  await app.cdp.waitFor(`window.__VA_TEST__ && window.__VA_TEST__.ctrl.ffStatus && window.__VA_TEST__.ctrl.ffStatus.installed`, { timeoutMs: 45000 });
  const ff = await app.cdp.eval(`window.__VA_TEST__.ctrl.ffStatus`);
  if (!ff.installed || !ff.verifiedOk) throw new Error(`Expected pre-installed FFmpeg to be verified: ${JSON.stringify(ff)}`);
  console.log(`[PASS] Recognizes existing local FFmpeg ${ff.version} (verifiedOk=${ff.verifiedOk}, selfTestPassed=${ff.selfTestPassed}) without downloading`);

  // Open FFmpeg dialog via real toolbar/status button and screenshot ready state.
  await app.cdp.clickSelector('[data-testid="status-ffmpeg-btn"]');
  await app.cdp.waitFor(`Array.from(document.querySelectorAll('.va-modal__title')).some(e => e.textContent.includes('FFmpeg 独立运行环境'))`, { timeoutMs: 10000 });
  await sleep(400);
  await app.cdp.screenshot(SHOT);
  await app.cdp.key('Escape');
  await sleep(300);

  await app.cdp.eval(`window.__VA_TEST__.openFiles([${JSON.stringify(FIXTURE)}])`);
  await app.cdp.waitFor(`window.__VA_TEST__.ctrl.jobStatus === 'completed' && window.__VA_TEST__.ctrl.buckets.length > 0`, { timeoutMs: 60000 });
  const stats = await app.cdp.eval(`({ packets: window.__VA_TEST__.ctrl.summary.totalPackets, codec: window.__VA_TEST__.ctrl.summary.metadata.videoStreams[0].codecName })`);
  console.log(`[PASS] Real analysis in user dist works: ${JSON.stringify(stats)}`);
  await app.cdp.screenshot(path.join(ROOT, 'preview', 'screenshots', 'release-e2e', '12-fixed-dist-real-analysis.png'));
  console.log(`Screenshots saved: ${SHOT}`);
} finally {
  await app.close();
}
