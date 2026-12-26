#!/usr/bin/env node
/**
 * Build VideoAnalyzer.exe and VideoAnalyzer-Maintenance.exe for Windows x64 (Tauri 2, --no-bundle).
 * - All caches (CARGO_HOME, CARGO_TARGET_DIR, TEMP, npm/pnpm caches) stay on E: via msvc-env.mjs.
 * - --no-bundle avoids downloading NSIS/WiX toolchains onto C: and avoids VBSCRIPT dependency.
 * - Both binaries embed the Vite multi-page dist/ (index.html for main, maintenance.html for maint).
 *
 * Usage:
 *   node scripts/build-windows.mjs              # build both release exes
 *   node scripts/build-windows.mjs --debug      # build debug exes (faster, debug_assertions on)
 *   node scripts/build-windows.mjs --main-only  # only main app
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { WORKSPACE, getMsvcEnv, spawnTool } from './msvc-env.mjs';

const args = new Set(process.argv.slice(2));
const isDebug = args.has('--debug');
const mainOnly = args.has('--main-only');
const maintOnly = args.has('--maint-only');

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function runNodeScript(relScript, scriptArgs = []) {
  const env = getMsvcEnv();
  const r = spawnTool('node', [path.join(WORKSPACE, relScript), ...scriptArgs], { env, cwd: WORKSPACE });
  if (r !== 0) { console.error(`Step failed: ${relScript}`); process.exit(r); }
}

console.log('==> [1/4] Building design tokens...');
runNodeScript('packages/design-tokens/scripts/build.mjs');

console.log('==> [2/4] TypeScript strict check...');
runNodeScript('node_modules/typescript/bin/tsc', ['--noEmit', '-p', 'tsconfig.json']);

console.log('==> [3/4] Vite production build (index.html + maintenance.html)...');
runNodeScript('node_modules/vite/bin/vite.js', ['build']);

const crates = [];
if (!maintOnly) crates.push({ dir: 'src-tauri', label: 'Video Analyzer (main)', exe: 'VideoAnalyzer.exe' });
if (!mainOnly) crates.push({ dir: 'installer-app', label: 'Video Analyzer Maintenance', exe: 'VideoAnalyzer-Maintenance.exe' });

console.log(`==> [4/4] Tauri release build (--no-bundle, profile=${isDebug ? 'debug' : 'release'})...`);
for (const c of crates) {
  const crateDir = path.join(WORKSPACE, c.dir);
  const tauriArgs = ['build', '--no-bundle'];
  if (isDebug) tauriArgs.push('--debug');
  console.log(`    Building ${c.label} in ${c.dir} ...`);
  const code = spawnTool('tauri', tauriArgs, { cwd: crateDir });
  if (code !== 0) {
    console.error(`Tauri build failed for ${c.label} (exit ${code})`);
    process.exit(code);
  }
}

const targetDir = path.join(WORKSPACE, 'target', isDebug ? 'debug' : 'release');
console.log('\nBuild artifacts:');
for (const c of crates) {
  const exePath = path.join(targetDir, c.exe);
  if (!fs.existsSync(exePath)) {
    console.error(`Expected binary missing: ${exePath}`);
    process.exit(1);
  }
  const sz = fs.statSync(exePath).size;
  console.log(`  ${exePath}  (${(sz / 1048576).toFixed(2)} MB)  sha256=${sha256File(exePath)}`);
}
