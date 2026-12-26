#!/usr/bin/env node
/**
 * Build the self-contained single-file installer: VideoAnalyzer-Setup-<version>.exe
 * - Embeds minisign-signed payload ZIP (main exe + licenses) into the installer at compile time via build.rs OUT_DIR.
 * - Public key is pinned at compile time inside the installer binary; no external zip or .pubkey needed at runtime.
 * - Payload intentionally excludes maintenance exe (avoids self-reference); installer copies itself as
 *   <install_dir>/VideoAnalyzer-Maintenance.exe after install and adds it to the state manifest.
 *
 * Usage: node scripts/build-installer.mjs [--key-dir <E:\path\to\keys>]
 */
import fs from 'node:fs';
import path from 'node:path';
import { WORKSPACE, getMsvcEnv, spawnTool } from './msvc-env.mjs';

function argVal(flag, def = null) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
}

const pkg = JSON.parse(fs.readFileSync(path.join(WORKSPACE, 'package.json'), 'utf8'));
const version = pkg.version;
const keyDir = path.resolve(WORKSPACE, argVal('--key-dir', path.join('.sandbox', 'release-signing-key')));
if (!keyDir.toUpperCase().startsWith('E:\\')) throw new Error(`Key dir must be on E: drive: ${keyDir}`);
fs.mkdirSync(keyDir, { recursive: true });

function runNodeScript(relScript, scriptArgs = []) {
  const r = spawnTool('node', [path.join(WORKSPACE, relScript), ...scriptArgs], { env: getMsvcEnv(), cwd: WORKSPACE });
  if (r !== 0) throw new Error(`Step failed: ${relScript} (${r})`);
}

console.log('==> [1/5] Tokens, TypeScript strict check, Vite production build...');
runNodeScript('packages/design-tokens/scripts/build.mjs');
runNodeScript('node_modules/typescript/bin/tsc', ['--noEmit', '-p', 'tsconfig.json']);
runNodeScript('node_modules/vite/bin/vite.js', ['build']);

console.log('==> [2/5] Building main release binary VideoAnalyzer.exe...');
let code = spawnTool('tauri', ['build', '--no-bundle'], { cwd: path.join(WORKSPACE, 'src-tauri') });
if (code !== 0) throw new Error(`Main app build failed (${code})`);

const mainExe = path.join(WORKSPACE, 'target', 'release', 'VideoAnalyzer.exe');
if (!fs.existsSync(mainExe)) throw new Error(`Missing main exe: ${mainExe}`);

console.log('==> [3/5] Packing & minisign-signing embedded payload (main exe + licenses, no self-reference)...');
const embRoot = path.join(WORKSPACE, 'target', 'embedded-payload');
const staging = path.join(embRoot, `staging-${version}`);
fs.rmSync(embRoot, { recursive: true, force: true });
fs.mkdirSync(path.join(staging, 'resources', 'licenses'), { recursive: true });

fs.copyFileSync(mainExe, path.join(staging, 'VideoAnalyzer.exe'));
fs.writeFileSync(path.join(staging, 'VERSION.txt'), `${version}\n`, 'utf8');
fs.copyFileSync(path.join(WORKSPACE, 'THIRD_PARTY_NOTICES.txt'), path.join(staging, 'THIRD_PARTY_NOTICES.txt'));
fs.copyFileSync(path.join(WORKSPACE, 'THIRD_PARTY_NOTICES.txt'), path.join(staging, 'resources', 'THIRD_PARTY_NOTICES.txt'));
for (const f of ['VideoAnalyzer-MIT.txt', 'GPL-3.0.txt', 'FFMPEG-GPL-NOTICE.txt', 'ECharts-Apache-2.0.txt', 'React-MIT.txt']) {
  fs.copyFileSync(path.join(WORKSPACE, 'resources', 'licenses', f), path.join(staging, 'resources', 'licenses', f));
}
fs.writeFileSync(path.join(staging, 'resources', 'README.txt'),
  `Video Analyzer ${version} by Mistvithra (Windows 11 x64)\n` +
  '开发署名：全程使用 Kimi K3.2 Flash 制作。\n' +
  'VideoAnalyzer.exe 为主程序；VideoAnalyzer-Maintenance.exe（由安装器复制）负责卸载与修复。\n',
  'utf8',
);

// Exact uncompressed byte sum of manifest payload files (maintenance exe copy size is additional ~15MB).
let uncompressedSum = 0;
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else uncompressedSum += fs.statSync(p).size;
  }
};
walk(staging);

const zipPath = path.join(embRoot, 'embedded-payload.zip');
const versionFile = path.join(embRoot, 'embedded-version.txt');
const uncompFile = path.join(embRoot, 'embedded-uncompressed.txt');
fs.writeFileSync(versionFile, `${version}\n`, 'utf8');
fs.writeFileSync(uncompFile, `${uncompressedSum}\n`, 'utf8');

if (!fs.existsSync(path.join(keyDir, 'minisign.key'))) {
  code = spawnTool('cargo', ['run', '-p', 'va-core', '--example', 'pack_payload', '--', 'keygen', keyDir], { cwd: WORKSPACE });
  if (code !== 0) throw new Error('Failed to generate minisign keypair');
}

code = spawnTool('cargo', [
  'run', '-p', 'va-core', '--example', 'pack_payload', '--',
  'pack', staging, zipPath, '--version', version, '--key', path.join(keyDir, 'minisign.key'),
], { cwd: WORKSPACE });
if (code !== 0) throw new Error('Failed to pack/sign embedded payload');

console.log('==> [4/5] Building self-contained installer with compile-time embedded payload...');
const maintEnv = {
  ...getMsvcEnv(),
  VA_EMBEDDED_PAYLOAD_ZIP: zipPath,
  VA_EMBEDDED_VERSION_FILE: versionFile,
  VA_EMBEDDED_UNCOMPRESSED_FILE: uncompFile,
};
code = spawnTool('tauri', ['build', '--no-bundle'], { cwd: path.join(WORKSPACE, 'installer-app'), env: maintEnv });
if (code !== 0) throw new Error(`Installer build failed (${code})`);

const builtMaint = path.join(WORKSPACE, 'target', 'release', 'VideoAnalyzer-Maintenance.exe');
const outDir = path.join(WORKSPACE, 'dist-release');
fs.mkdirSync(outDir, { recursive: true });
const setupOut = path.join(outDir, `VideoAnalyzer-Setup-${version}.exe`);
fs.copyFileSync(builtMaint, setupOut);
// Also refresh installed maintenance binary in the portable deliverable folder (note: it embeds same payload too).
fs.copyFileSync(builtMaint, path.join(WORKSPACE, 'target', 'release', 'VideoAnalyzer-Maintenance.exe'));

console.log('==> [5/5] Artifacts ready:');
console.log(`  ${setupOut} (${(fs.statSync(setupOut).size / 1048576).toFixed(2)} MB)`);
