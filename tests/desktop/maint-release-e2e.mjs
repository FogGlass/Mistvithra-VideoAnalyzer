/**
 * Real Windows x64 Release E2E for VideoAnalyzer-Maintenance.exe (install / update / repair / uninstall).
 * Drives real Tauri windows via CDP mouse clicks, real keyboard input, and real IPC events.
 *
 * Security & filesystem discipline:
 * - Everything lives inside E:\Workbuddy Projects\.sandbox\maint-e2e (deleted & recreated at start).
 * - allow_system_integration = false on every install/update/repair/uninstall (zero HKCU / shortcut writes).
 * - Verifies read-only that NO Video Analyzer .lnk appears on real user/Public Desktop or Start Menu.
 * - Payloads are signed with a local throwaway Ed25519 minisign keypair; release binary enforces signature + SHA256.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchTauriApp, sleep } from '../../scripts/cdp-webview2.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TARGET_REL = path.join(ROOT, 'target', 'release');
const MAIN_EXE = path.join(TARGET_REL, 'VideoAnalyzer.exe');
const MAINT_EXE = path.join(TARGET_REL, 'VideoAnalyzer-Maintenance.exe');
const SB = path.join(ROOT, '.sandbox', 'maint-e2e');
const SHOTS = path.join(ROOT, 'preview', 'screenshots', 'release-e2e-maint');

if (!fs.existsSync(MAIN_EXE) || !fs.existsSync(MAINT_EXE)) {
  throw new Error('Release binaries missing under target/release. Run scripts/build-windows.mjs first.');
}

// Safety guard: only ever wipe this exact sandbox path on E:.
if (SB !== 'E:\\Workbuddy Projects\\.sandbox\\maint-e2e') throw new Error('Sandbox path guard failed');
fs.rmSync(SB, { recursive: true, force: true });
fs.mkdirSync(SB, { recursive: true });
fs.mkdirSync(SHOTS, { recursive: true });

const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

function runPack(args) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'pack-payload.mjs'), ...args], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`pack-payload failed: ${r.stdout}\n${r.stderr}`);
  const lines = r.stdout.trim().split(/\r?\n/);
  const lastJson = [...lines].reverse().find((l) => l.trim().startsWith('{'));
  return JSON.parse(lastJson);
}

console.log('=== Packing signed v0.1.0 and v0.1.1 payloads + negative-test payloads ===');
const KEY_DIR = path.join(SB, 'signing-release');
const ATK_KEY_DIR = path.join(SB, 'signing-attacker');
const OUT_SIGNED = path.join(SB, 'payloads');

const v1 = runPack(['--version', '0.1.0', '--key-dir', KEY_DIR, '--out-dir', OUT_SIGNED]);
const v2 = runPack(['--version', '0.1.1', '--key-dir', KEY_DIR, '--out-dir', OUT_SIGNED]);
const UNSIGNED_DIR = path.join(SB, 'payloads-unsigned');
const unsignedPkg = runPack(['--version', '0.1.0-unsigned', '--key-dir', KEY_DIR, '--out-dir', UNSIGNED_DIR, '--no-sign']);
const ATK_DIR = path.join(SB, 'payloads-attacker');
const atkPkg = runPack(['--version', '9.9.9', '--key-dir', ATK_KEY_DIR, '--out-dir', ATK_DIR]);

// Trust anchor pinned public key (as if compiled into official bootstrapper / passed via --pubkey).
const PINNED_PUBKEY = fs.readFileSync(path.join(KEY_DIR, 'minisign.pub.b64'), 'utf8').trim();
const ATK_PUBKEY = fs.readFileSync(path.join(ATK_KEY_DIR, 'minisign.pub.b64'), 'utf8').trim();
if (PINNED_PUBKEY === ATK_PUBKEY) throw new Error('Generated keys must differ');

// Read-only baseline of user/public shortcuts to prove zero system integration side effects.
const shortcutDirs = [
  process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'Desktop') : null,
  process.env.APPDATA ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs') : null,
  'C:\\Users\\Public\\Desktop',
].filter(Boolean);
const countShortcuts = () => shortcutDirs.reduce((n, d) => {
  try { return n + fs.readdirSync(d, { recursive: true }).filter((f) => String(f).toLowerCase().includes('video analyzer')).length; } catch { return n; }
}, 0);
const baselineShortcuts = countShortcuts();

let passCount = 0;
const failures = [];
function check(cond, label, detail = '') {
  if (cond) { passCount += 1; console.log(`  [PASS] ${label}`); }
  else { failures.push(label); console.error(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''}`); }
}

let portSeq = 9360;
async function launchMaint({ mode, installDir, dataDir, payloadZip, payloadSha, pubkey, extraArgs = [], portName }) {
  const port = ++portSeq;
  const args = [
    '--mode', mode,
    '--install-dir', installDir,
    '--data-dir', dataDir,
    ...(payloadZip ? ['--payload', payloadZip] : []),
    ...(payloadSha ? ['--sha256', payloadSha] : []),
    ...(pubkey ? ['--pubkey', pubkey] : []),
    ...extraArgs,
  ];
  return launchTauriApp({
    exePath: MAINT_EXE,
    args,
    env: {},
    port,
    workDir: path.join(SB, `wdr-${portName || port}`),
    matchUrl: 'maintenance.html',
    viewport: { width: 820, height: 550 },
    timeoutMs: 90000,
  });
}

async function clickByText(cdp, selector, text) {
  const pos = await cdp.eval(`(() => {
    const els = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
    const el = els.find((e) => e.textContent.replace(/\\s+/g, ' ').includes(${JSON.stringify(text)}) && e.getBoundingClientRect().width > 0);
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { cx: r.x + r.width / 2, cy: r.y + r.height / 2 };
  })()`);
  if (!pos) throw new Error(`Element matching "${text}" not found (${selector})`);
  await cdp.clickPoint(pos.cx, pos.cy);
  await sleep(80);
}

// ============================================================================
// 1. Release refuses UNSIGNED payloads even when user clicks 开始安装.
// ============================================================================
console.log('\n--- Test 1: Release refuses unsigned payload (zero bytes written) ---');
{
  const target = path.join(SB, 't1-unsigned-target');
  const app = await launchMaint({
    mode: 'install', installDir: target, dataDir: path.join(target, 'data'),
    payloadZip: unsignedPkg.zip, payloadSha: unsignedPkg.sha256, pubkey: PINNED_PUBKEY, portName: 't1',
  });
  try {
    await app.cdp.waitFor(`document.querySelector('[data-testid="btn-start-install"]')`, { timeoutMs: 30000 });
    await app.cdp.waitFor(`!document.querySelector('[data-testid="btn-start-install"]').disabled`, { timeoutMs: 15000 });
    const ctx = await app.cdp.eval(`window.__VA_MAINT_TEST__.getContext()`);
    check(ctx.allowUnsignedTest === false, 'Release build reports allowUnsignedTest=false (no bypass switch available)');
    check(await app.cdp.eval(`!document.querySelector('[data-testid="allow-sys-checkbox"]').checked`), 'HKCU/shortcut system integration unchecked by default');
    await app.cdp.clickSelector('[data-testid="btn-start-install"]');
    await app.cdp.waitFor(`window.__VA_MAINT_TEST__ && document.querySelector('[data-testid="software-progress-band"]')`, { timeoutMs: 15000 });
    await app.cdp.waitFor(`Boolean(document.querySelector('.inline-error'))`, { timeoutMs: 20000, label: 'unsigned payload rejected with inline error' });
    const errText = await app.cdp.eval(`Array.from(document.querySelectorAll('.inline-error')).map(e=>e.textContent).join(' | ')`);
    check(errText.includes('签名') || errText.includes('公钥') || errText.includes('SIGNATURE'), 'Release rejects unsigned payload citing signature requirement', errText.slice(0, 160));
    const written = fs.existsSync(target) ? fs.readdirSync(target).filter((x) => x !== 'data') : [];
    check(written.length === 0, 'Unsigned rejection wrote ZERO program files', written.join(','));
    await app.cdp.screenshot(path.join(SHOTS, '01-unsigned-refused-release.png'));
  } finally { await app.close(); }
}

// ============================================================================
// 2. Attacker-signed payload rejected against pinned trusted public key.
// ============================================================================
console.log('\n--- Test 2: Attacker-signed payload rejected against pinned pubkey ---');
{
  const target = path.join(SB, 't2-attacker-target');
  const app = await launchMaint({
    mode: 'install', installDir: target, dataDir: path.join(target, 'data'),
    payloadZip: atkPkg.zip, payloadSha: atkPkg.sha256, pubkey: PINNED_PUBKEY, portName: 't2',
  });
  try {
    await app.cdp.waitFor(`(() => { const e = document.querySelector('[data-testid="btn-start-install"]'); return Boolean(e) && !e.disabled; })()`, { timeoutMs: 20000 });
    // Verify our UI did NOT auto-trust attacker's .pubkey next to the zip.
    const ctx = await app.cdp.eval(`window.__VA_MAINT_TEST__.getContext()`);
    check(ctx.publicKeyText === PINNED_PUBKEY, 'Public key trust anchor comes from --pubkey, NOT untrusted <zip>.pubkey sidecar');
    await app.cdp.clickSelector('[data-testid="btn-start-install"]');
    await app.cdp.waitFor(`Boolean(document.querySelector('.inline-error'))`, { timeoutMs: 20000 });
    const errText = await app.cdp.eval(`Array.from(document.querySelectorAll('.inline-error')).map(e=>e.textContent).join(' | ')`);
    check(errText.includes('签名') || errText.includes('SIGNATURE'), 'Attacker minisign signature rejected cryptographically', errText.slice(0, 160));
    const written = fs.existsSync(target) ? fs.readdirSync(target).filter((x) => x !== 'data') : [];
    check(written.length === 0, 'Attacker payload wrote ZERO program files');
    await app.cdp.screenshot(path.join(SHOTS, '02-attacker-signature-refused.png'));
  } finally { await app.close(); }
}

// ============================================================================
// 3. Real signed install v0.1.0 into clean sandbox directory (no FFmpeg download).
// ============================================================================
const INSTALL_DIR = path.join(SB, 'install-root', 'VideoAnalyzer');
console.log('\n--- Test 3: Real signed install v0.1.0 ---');
{
  const app = await launchMaint({
    mode: 'install', installDir: INSTALL_DIR, dataDir: path.join(INSTALL_DIR, 'data'),
    payloadZip: v1.zip, payloadSha: v1.sha256, pubkey: PINNED_PUBKEY, portName: 't3-install',
  });
  try {
    await app.cdp.waitFor(`(() => { const e = document.querySelector('[data-testid="btn-start-install"]'); return Boolean(e) && !e.disabled; })()`, { timeoutMs: 20000 });
    // Uncheck FFmpeg download for deterministic fast test (verified separately via cancel test).
    const ffCbChecked = await app.cdp.eval(`(() => { const cb = document.querySelector('.opt-item input[type="checkbox"]'); return cb.checked; })()`);
    if (ffCbChecked) {
      await app.cdp.eval(`(() => { const cb = document.querySelector('.opt-item input[type="checkbox"]'); cb.click(); })()`);
    }
    await sleep(200);
    await app.cdp.screenshot(path.join(SHOTS, '03-install-options-real.png'));
    await app.cdp.clickSelector('[data-testid="btn-start-install"]');
    await app.cdp.waitFor(`window.__VA_MAINT_TEST__`, { timeoutMs: 5000 });
    await app.cdp.waitFor(`document.querySelector('[data-testid="inst-body"] .done-hero')`, { timeoutMs: 60000, label: 'install reached done page' });
    await app.cdp.screenshot(path.join(SHOTS, '04-install-done-real.png'));

    check(fs.existsSync(path.join(INSTALL_DIR, 'VideoAnalyzer.exe')), 'Installed VideoAnalyzer.exe exists on disk');
    check(fs.existsSync(path.join(INSTALL_DIR, 'VideoAnalyzer-Maintenance.exe')), 'Installed VideoAnalyzer-Maintenance.exe exists on disk');
    check(sha256File(path.join(INSTALL_DIR, 'VideoAnalyzer.exe')) === sha256File(MAIN_EXE), 'Installed VideoAnalyzer.exe SHA256 matches exact build artifact');
    const stManifest = JSON.parse(fs.readFileSync(path.join(INSTALL_DIR, '.video-analyzer-manifest.json'), 'utf8'));
    check(stManifest.version === '0.1.0', 'Installation state manifest version = 0.1.0');
    check(fs.existsSync(path.join(INSTALL_DIR, 'resources', 'licenses', 'GPL-3.0.txt')), 'GPL-3.0 license bundled & installed into resources/licenses');
    const leftovers = fs.readdirSync(INSTALL_DIR).filter((f) => f.startsWith('.va-'));
    check(leftovers.length === 0, 'Zero .va-old-* / .va-new-* transaction leftovers after install');

    // Seed realistic user data into installed data dir + personal non-manifest files into root.
    const dataDir = path.join(INSTALL_DIR, 'data');
    fs.mkdirSync(path.join(dataDir, 'records'), { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'exports'), { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'fonts', 'library'), { recursive: true });
    const seededSettings = JSON.stringify({
      theme: 'light',
      fonts: { ui: { source: 'preset', family: 'Consolas' }, cjk: { source: 'default', family: '' }, mono: { source: 'preset', family: 'Consolas' } },
      recentFiles: [], bucketWidthSec: 0.5, showAreaFill: true, yLogScale: false,
    }, null, 2);
    fs.writeFileSync(path.join(dataDir, 'settings.json'), seededSettings, 'utf8');
    fs.writeFileSync(path.join(dataDir, 'records', 'analysis-history.json'), '{"file":"my-real-history","entries":3}', 'utf8');
    fs.writeFileSync(path.join(dataDir, 'exports', 'user-report.csv'), 'col1,col2\n1,2\n', 'utf8');
    fs.writeFileSync(path.join(dataDir, 'user-keep.txt'), 'personal data file created by user inside data root', 'utf8');
    fs.writeFileSync(path.join(dataDir, 'fonts', 'library', 'user-font-sample.bin'), Buffer.from('user font bytes'), 'utf8');
    fs.writeFileSync(path.join(INSTALL_DIR, '我的笔记-绝不删除.txt'), 'personal note placed next to exe', 'utf8');
    fs.writeFileSync(path.join(INSTALL_DIR, 'user-dropped-extra.dll'), 'unlisted extra file', 'utf8');
    console.log('  Seeded user settings, records, exports, font sample, personal root files.');
  } finally {
    // Close without launching installed app (uncheck launchAfter before clicking done? We use maintInvoke exit directly).
    await app.cdp.eval(`window.__VA_MAINT_TEST__.maintInvoke('exit_maintenance', { installDir: null, launchLeftoverHelper: false })`).catch(() => {});
    await sleep(1200);
    await app.close();
  }
}

// ============================================================================
// 4. Update v0.1.0 -> v0.1.1 preserving user data + verify shared font/theme settings.
// ============================================================================
console.log('\n--- Test 4: Signed update v0.1.0 -> v0.1.1 with data retention ---');
{
  // Run maintenance from an external runner dir (maintenance exe outside target install dir).
  const runnerDir = path.join(SB, 'external-maint-runner');
  fs.mkdirSync(runnerDir, { recursive: true });
  const runnerExe = path.join(runnerDir, 'VideoAnalyzer-Maintenance.exe');
  fs.copyFileSync(MAINT_EXE, runnerExe);

  const port = 9410;
  const app = await launchTauriApp({
    exePath: runnerExe,
    args: ['--mode', 'update', '--install-dir', INSTALL_DIR, '--data-dir', path.join(INSTALL_DIR, 'data'), '--payload', v2.zip, '--sha256', v2.sha256, '--pubkey', PINNED_PUBKEY],
    env: {}, port, workDir: path.join(SB, 'wdr-t4-update'), matchUrl: 'maintenance.html',
    viewport: { width: 820, height: 550 }, timeoutMs: 90000,
  });
  try {
    await app.cdp.waitFor(`window.__VA_MAINT_TEST__`, { timeoutMs: 30000 });
    await app.cdp.waitFor(`(() => { const e = document.querySelector('[data-testid="btn-start-update"]'); return Boolean(e) && !e.disabled; })()`, { timeoutMs: 20000 });
    await app.cdp.screenshot(path.join(SHOTS, '05-update-notes-real-versions.png'));
    await app.cdp.clickSelector('[data-testid="btn-start-update"]');
    await app.cdp.waitFor(`document.querySelector('[data-testid="inst-body"] .done-hero')`, { timeoutMs: 60000, label: 'update done page' });
    await app.cdp.screenshot(path.join(SHOTS, '06-update-done-real.png'));

    check(fs.readFileSync(path.join(INSTALL_DIR, 'VERSION.txt'), 'utf8').trim() === '0.1.1', 'VERSION.txt updated to 0.1.1');
    const manifest2 = JSON.parse(fs.readFileSync(path.join(INSTALL_DIR, '.video-analyzer-manifest.json'), 'utf8'));
    check(manifest2.version === '0.1.1', 'Install manifest version updated to 0.1.1');
    check(fs.readFileSync(path.join(INSTALL_DIR, 'data', 'settings.json'), 'utf8').includes('"theme": "light"'), 'settings.json (light theme + custom font) 100% preserved across update');
    check(fs.readFileSync(path.join(INSTALL_DIR, 'data', 'user-keep.txt'), 'utf8').startsWith('personal data'), 'data/user-keep.txt preserved across update');
    check(fs.existsSync(path.join(INSTALL_DIR, '我的笔记-绝不删除.txt')), 'User note in install root preserved across update');
    check(fs.existsSync(path.join(INSTALL_DIR, 'data', 'records', 'analysis-history.json')), 'Analysis history preserved across update');
    check(fs.existsSync(path.join(INSTALL_DIR, 'data', 'fonts', 'library', 'user-font-sample.bin')), 'Font library files preserved across update');

    // Graceful exit of external maintenance (do not launch from this window — we launch installed exe explicitly next).
    await app.cdp.eval(`window.__VA_MAINT_TEST__.maintInvoke('exit_maintenance', { installDir: null, launchLeftoverHelper: false })`).catch(() => {});
    await sleep(1200);
  } finally { await app.close(); }

  // Verify installed main app picks up the SAME settings.json (theme + fonts) and maintenance shares them.
  const portMain = 9411;
  const instMain = await launchTauriApp({
    exePath: path.join(INSTALL_DIR, 'VideoAnalyzer.exe'),
    args: [], env: {}, // no VA_DATA_DIR override -> defaults to <exe_dir>/data
    port: portMain, workDir: path.join(SB, 'wdr-installed-main'), matchUrl: 'tauri.localhost',
    viewport: { width: 1280, height: 800 }, timeoutMs: 90000,
  });
  try {
    await instMain.cdp.waitFor(`window.__VA_TEST__`, { timeoutMs: 45000 });
    await instMain.cdp.waitFor(`document.documentElement.getAttribute('data-theme') === 'light'`, { timeoutMs: 20000 });
    const monoVar = await instMain.cdp.eval(`getComputedStyle(document.documentElement).getPropertyValue('--va-font-family-mono').trim()`);
    check(monoVar.includes('Consolas'), 'Installed main app loaded updated settings.json (theme=light, mono=Consolas) without overrides', monoVar);
    await instMain.cdp.screenshot(path.join(SHOTS, '07-installed-app-light-and-custom-font.png'));
  } finally { await instMain.close(); }
  await sleep(600);
}

// ============================================================================
// 5. Repair restores damaged program file while keeping user data.
// ============================================================================
console.log('\n--- Test 5: Signed repair restores damaged resource files ---');
{
  // Damage program files (NOT user files).
  fs.rmSync(path.join(INSTALL_DIR, 'THIRD_PARTY_NOTICES.txt'));
  fs.writeFileSync(path.join(INSTALL_DIR, 'VERSION.txt'), 'corrupted-version', 'utf8');

  const port = 9412;
  const app = await launchTauriApp({
    exePath: MAINT_EXE,
    args: ['--mode', 'repair', '--install-dir', INSTALL_DIR, '--data-dir', path.join(INSTALL_DIR, 'data'), '--payload', v2.zip, '--sha256', v2.sha256, '--pubkey', PINNED_PUBKEY],
    env: {}, port, workDir: path.join(SB, 'wdr-t5-repair'), matchUrl: 'maintenance.html',
    viewport: { width: 820, height: 550 }, timeoutMs: 90000,
  });
  try {
    await app.cdp.waitFor(`(() => { const e = document.querySelector('[data-testid="btn-start-update"]'); return Boolean(e) && !e.disabled; })()`, { timeoutMs: 20000 });
    await app.cdp.screenshot(path.join(SHOTS, '08-repair-options-real.png'));
    await app.cdp.clickSelector('[data-testid="btn-start-update"]');
    await app.cdp.waitFor(`document.querySelector('[data-testid="inst-body"] .done-hero')`, { timeoutMs: 60000, label: 'repair done page' });
    await app.cdp.screenshot(path.join(SHOTS, '09-repair-done-real.png'));

    check(fs.existsSync(path.join(INSTALL_DIR, 'THIRD_PARTY_NOTICES.txt')), 'Repair restored deleted THIRD_PARTY_NOTICES.txt');
    check(fs.readFileSync(path.join(INSTALL_DIR, 'VERSION.txt'), 'utf8').trim() === '0.1.1', 'Repair restored corrupted VERSION.txt to 0.1.1');
    check(fs.existsSync(path.join(INSTALL_DIR, 'data', 'user-keep.txt')) && fs.existsSync(path.join(INSTALL_DIR, '我的笔记-绝不删除.txt')), 'Repair kept all user files untouched');
  } finally { await app.close(); }
}

// ============================================================================
// 6. Uninstall: default retention, DELETE backend gate, helper cleanup, personal file safety.
// ============================================================================
console.log('\n--- Test 6: Uninstall with selective deletion + retention + self-cleanup ---');
{
  // Launch maintenance FROM INSIDE install dir (tests self-exe exclusion and post-exit helper).
  const internalMaint = path.join(INSTALL_DIR, 'VideoAnalyzer-Maintenance.exe');
  const port = 9413;
  const app = await launchTauriApp({
    exePath: internalMaint,
    args: ['--mode', 'uninstall', '--install-dir', INSTALL_DIR, '--data-dir', path.join(INSTALL_DIR, 'data')],
    env: {}, port, workDir: path.join(SB, 'wdr-t6-uninstall'), matchUrl: 'maintenance.html',
    viewport: { width: 820, height: 550 }, timeoutMs: 90000,
  });
  try {
    await app.cdp.waitFor(`window.__VA_MAINT_TEST__`, { timeoutMs: 30000 });
    await app.cdp.waitFor(`document.querySelector('[data-testid="u-check-settings"]')`, { timeoutMs: 20000 });
    const defaults = await app.cdp.eval(`({
      program: document.querySelector('[data-testid="u-check-program"]').checked,
      settings: document.querySelector('[data-testid="u-check-settings"]').checked,
      records: document.querySelector('[data-testid="u-check-records"]').checked,
      ffmpeg: document.querySelector('[data-testid="u-check-ffmpeg"]').checked,
    })`);
    check(defaults.program === true && defaults.settings === false && defaults.records === false && defaults.ffmpeg === false, 'Uninstall defaults: program checked, all personal categories unchecked', JSON.stringify(defaults));
    await app.cdp.screenshot(path.join(SHOTS, '10-uninstall-default-retention.png'));

    // Open confirm without protected categories -> no DELETE required, Cancel focused by default; close via Escape.
    await app.cdp.clickSelector('[data-testid="btn-uninstall-next"]');
    await app.cdp.waitFor(`document.querySelector('[data-testid="btn-confirm-delete"]')`, { timeoutMs: 10000 });
    check(await app.cdp.eval(`!document.querySelector('[data-testid="btn-confirm-delete"]').disabled`), 'Program-only removal does not require DELETE text');
    await app.cdp.waitFor(`document.activeElement?.classList.contains('u-cancel-safe-btn')`, { timeoutMs: 3000, label: 'focus moved to Cancel' });
    check(await app.cdp.eval(`document.activeElement?.classList.contains('u-cancel-safe-btn')`), 'Uninstall confirm modal defaults focus to safe Cancel button');
    await app.cdp.key('Escape');
    await sleep(250);

    // Now select settings + records (protected categories) via real mouse clicks on labels/checkboxes.
    await app.cdp.clickSelector('[data-testid="u-check-settings"]');
    await app.cdp.clickSelector('[data-testid="u-check-records"]');
    await app.cdp.clickSelector('[data-testid="btn-uninstall-next"]');
    await app.cdp.waitFor(`document.querySelector('[data-testid="confirm-delete-input"]')`, { timeoutMs: 10000 });
    check(await app.cdp.eval(`document.querySelector('[data-testid="btn-confirm-delete"]').disabled`), 'DELETE button disabled before typing confirmation');

    await app.cdp.clickSelector('[data-testid="confirm-delete-input"]');
    await app.cdp.insertText('delete'); // lowercase must NOT pass
    await sleep(120);
    check(await app.cdp.eval(`document.querySelector('[data-testid="btn-confirm-delete"]').disabled`), 'Lowercase "delete" rejected by DELETE gate');

    await app.cdp.eval(`(() => { const i = document.querySelector('[data-testid="confirm-delete-input"]'); i.value = ''; i.dispatchEvent(new Event('input', {bubbles:true})); })()`);
    // Clear via React native setter to ensure state sync.
    await cdpClearInput(app.cdp, '[data-testid="confirm-delete-input"]');
    await app.cdp.insertText('DELETE');
    await sleep(120);
    await app.cdp.screenshot(path.join(SHOTS, '11-uninstall-delete-gate-armed.png'));
    check(!(await app.cdp.eval(`document.querySelector('[data-testid="btn-confirm-delete"]').disabled`)), 'Exact uppercase DELETE enables confirm button');

    await app.cdp.clickSelector('[data-testid="btn-confirm-delete"]');
    await app.cdp.waitFor(`document.querySelector('[data-testid="btn-uninstall-exit"]')`, { timeoutMs: 60000, label: 'uninstall completed page reached' });
    await sleep(300);
    await app.cdp.screenshot(path.join(SHOTS, '12-uninstall-completed-report.png'));

    // Verify selective removal vs retention BEFORE clicking exit.
    check(!fs.existsSync(path.join(INSTALL_DIR, 'VideoAnalyzer.exe')), 'VideoAnalyzer.exe removed from disk');
    check(!fs.existsSync(path.join(INSTALL_DIR, 'THIRD_PARTY_NOTICES.txt')), 'Manifest-listed program resources removed from disk');
    check(!fs.existsSync(path.join(INSTALL_DIR, 'data', 'settings.json')), 'settings.json deleted ONLY because user explicitly checked it + typed DELETE');
    check(!fs.existsSync(path.join(INSTALL_DIR, 'data', 'records')), 'Analysis records deleted ONLY because explicitly checked');
    check(fs.existsSync(path.join(INSTALL_DIR, 'data', 'user-keep.txt')), 'Unlisted user file inside data/ (user-keep.txt) PRESERVED (never blanket-deleted)');
    check(fs.existsSync(path.join(INSTALL_DIR, 'data', 'exports', 'user-report.csv')), 'Unselected exports category preserved');
    check(fs.existsSync(path.join(INSTALL_DIR, '我的笔记-绝不删除.txt')), 'Personal non-manifest note in install root PRESERVED');
    check(fs.existsSync(path.join(INSTALL_DIR, 'user-dropped-extra.dll')), 'Unlisted file in install root PRESERVED');

    // Click real Exit -> self-cleanup helper removes maintenance exe after GUI exits, preserves non-empty dir & personal files.
    await app.cdp.clickSelector('[data-testid="btn-uninstall-exit"]');
    let maintGone = false;
    for (let i = 0; i < 40; i += 1) {
      if (!fs.existsSync(internalMaint)) { maintGone = true; break; }
      await sleep(300);
    }
    await sleep(2500); // give helper cmd del time to remove its own helper exe
    check(maintGone, 'Running maintenance exe removed from install dir by post-exit helper');
    check(fs.existsSync(path.join(INSTALL_DIR, '我的笔记-绝不删除.txt')) && fs.existsSync(path.join(INSTALL_DIR, 'data', 'user-keep.txt')), 'Install dir and user files still present (helper only removes empty dirs, never user files)');
    const helperLeftovers = fs.readdirSync(SB).filter((f) => f.startsWith('.va-leftover-helper-'));
    check(helperLeftovers.length === 0, 'Zero .va-leftover-helper-* temporary exe files left behind', helperLeftovers.join(','));
  } finally { await app.close(); }
}

// ============================================================================
// 7. Full uninstall with ALL categories checked + DELETE removes everything cleanly.
// ============================================================================
console.log('\n--- Test 7: Full clean uninstall with DELETE of all categories ---');
{
  const FULL_DIR = path.join(SB, 'full-clean-target');
  const runnerDir = path.join(SB, 'external-maint-runner');
  const runnerExe = path.join(runnerDir, 'VideoAnalyzer-Maintenance.exe');
  const app = await launchTauriApp({
    exePath: runnerExe,
    args: ['--mode', 'install', '--install-dir', FULL_DIR, '--data-dir', path.join(FULL_DIR, 'data'), '--payload', v2.zip, '--sha256', v2.sha256, '--pubkey', PINNED_PUBKEY],
    env: {}, port: 9421, workDir: path.join(SB, 'wdr-t7a-install'), matchUrl: 'maintenance.html',
    viewport: { width: 820, height: 550 }, timeoutMs: 90000,
  });
  try {
    await app.cdp.waitFor(`(() => { const e = document.querySelector('[data-testid="btn-start-install"]'); return Boolean(e) && !e.disabled; })()`, { timeoutMs: 20000 });
    await app.cdp.eval(`(() => { const cb = document.querySelector('.opt-item input[type="checkbox"]'); if (cb.checked) cb.click(); })()`);
    await sleep(150);
    await app.cdp.clickSelector('[data-testid="btn-start-install"]');
    await app.cdp.waitFor(`document.querySelector('[data-testid="inst-body"] .done-hero')`, { timeoutMs: 60000 });
    check(fs.existsSync(path.join(FULL_DIR, 'VideoAnalyzer.exe')), 'Second sandbox install completed for full-clean test');
  } finally { await app.close(); }

  // Now uninstall ALL protected categories from external runner.
  const app2 = await launchTauriApp({
    exePath: runnerExe,
    args: ['--mode', 'uninstall', '--install-dir', FULL_DIR, '--data-dir', path.join(FULL_DIR, 'data')],
    env: {}, port: 9422, workDir: path.join(SB, 'wdr-t7b-uninstall'), matchUrl: 'maintenance.html',
    viewport: { width: 820, height: 550 }, timeoutMs: 90000,
  });
  try {
    await app2.cdp.waitFor(`document.querySelector('[data-testid="u-check-settings"]')`, { timeoutMs: 20000 });
    for (const id of ['ffmpeg', 'settings', 'records', 'exports', 'cache', 'logs']) {
      await app2.cdp.clickSelector(`[data-testid="u-check-${id}"]`);
    }
    await app2.cdp.clickSelector('[data-testid="btn-uninstall-next"]');
    await app2.cdp.waitFor(`document.querySelector('[data-testid="confirm-delete-input"]')`, { timeoutMs: 10000 });
    await app2.cdp.clickSelector('[data-testid="confirm-delete-input"]');
    await app2.cdp.insertText('DELETE');
    await sleep(100);
    await app2.cdp.clickSelector('[data-testid="btn-confirm-delete"]');
    await app2.cdp.waitFor(`document.querySelector('[data-testid="btn-uninstall-exit"]')`, { timeoutMs: 60000 });
    await app2.cdp.clickSelector('[data-testid="btn-uninstall-exit"]');
    await sleep(1500);
    check(!fs.existsSync(FULL_DIR), 'Full clean uninstall removed install directory completely (no user files remained)');
  } finally { await app2.close(); }
}

const afterShortcuts = countShortcuts();
check(afterShortcuts === baselineShortcuts, 'Zero Video Analyzer shortcuts created or touched on real Desktop/Start Menu (HKCU safety verified)', `baseline=${baselineShortcuts} after=${afterShortcuts}`);

console.log(`\n=== Maintenance Release E2E summary: ${passCount} passed, ${failures.length} failed ===`);
if (failures.length) {
  for (const f of failures) console.error('  FAILED:', f);
  process.exitCode = 1;
}

async function cdpClearInput(cdp, selector) {
  await cdp.eval(`(() => {
    const i = document.querySelector(${JSON.stringify(selector)});
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(i, '');
    i.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(60);
}
