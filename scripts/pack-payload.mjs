#!/usr/bin/env node
/**
 * Package built release binaries + licenses into a signed payload ZIP for the maintenance app.
 *
 * Usage:
 *   node scripts/pack-payload.mjs --version 0.1.0 [--out-dir .sandbox/payloads] [--key-dir .sandbox/signing] [--no-sign] [--debug-binaries]
 *
 * If --key-dir is omitted, uses .sandbox/signing and auto-generates a local Ed25519 minisign keypair
 * via `cargo run -p va-core --example pack_payload -- keygen ...` when missing.
 * Output: <out-dir>/VideoAnalyzer-<version>-payload.zip (+ .sha256, .minisig, .pubkey)
 */
import fs from 'node:fs';
import path from 'node:path';
import { WORKSPACE, spawnTool } from './msvc-env.mjs';

function argVal(flag, def = null) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
}
const has = (f) => process.argv.includes(f);

const version = argVal('--version', JSON.parse(fs.readFileSync(path.join(WORKSPACE, 'package.json'), 'utf8')).version);
const outDir = path.resolve(WORKSPACE, argVal('--out-dir', '.sandbox/payloads'));
const keyDir = path.resolve(WORKSPACE, argVal('--key-dir', '.sandbox/signing'));
const sign = !has('--no-sign');
const profileDir = has('--debug-binaries') ? 'debug' : 'release';

for (const p of [outDir, keyDir]) {
  if (!p.toUpperCase().startsWith('E:\\')) throw new Error(`Refusing to write outside E: drive: ${p}`);
  fs.mkdirSync(p, { recursive: true });
}

if (sign && !fs.existsSync(path.join(keyDir, 'minisign.key'))) {
  console.log(`==> Generating local minisign keypair in ${keyDir} (tooling/sandbox signing only)`);
  const code = spawnTool('cargo', ['run', '-p', 'va-core', '--example', 'pack_payload', '--', 'keygen', keyDir], { cwd: WORKSPACE });
  if (code !== 0) process.exit(code);
}

const targetDir = path.join(WORKSPACE, 'target', profileDir);
const mainExe = path.join(targetDir, 'VideoAnalyzer.exe');
const maintExe = path.join(targetDir, 'VideoAnalyzer-Maintenance.exe');
if (!fs.existsSync(mainExe) || !fs.existsSync(maintExe)) {
  throw new Error(`Both binaries must exist under ${targetDir}. Run scripts/build-windows.mjs first.`);
}

const stagingDir = path.join(outDir, `staging-${version}-${profileDir}`);
fs.rmSync(stagingDir, { recursive: true, force: true });
fs.mkdirSync(path.join(stagingDir, 'resources', 'licenses'), { recursive: true });

fs.copyFileSync(mainExe, path.join(stagingDir, 'VideoAnalyzer.exe'));
fs.copyFileSync(maintExe, path.join(stagingDir, 'VideoAnalyzer-Maintenance.exe'));
fs.writeFileSync(path.join(stagingDir, 'VERSION.txt'), `${version}\n`, 'utf8');

for (const f of ['VideoAnalyzer-MIT.txt', 'GPL-3.0.txt', 'FFMPEG-GPL-NOTICE.txt', 'ECharts-Apache-2.0.txt', 'React-MIT.txt']) {
  fs.copyFileSync(path.join(WORKSPACE, 'resources', 'licenses', f), path.join(stagingDir, 'resources', 'licenses', f));
}
const pubB64File = path.join(keyDir, 'minisign.pub.b64');
if (sign && fs.existsSync(pubB64File)) {
  // Pin the trusted verification public key inside protected resources/ of the payload so installed copies can
  // verify future signed updates without manual --pubkey passing (verified by outer signature on every update).
  fs.copyFileSync(pubB64File, path.join(stagingDir, 'resources', 'update_pubkey.txt'));
}
fs.copyFileSync(path.join(WORKSPACE, 'THIRD_PARTY_NOTICES.txt'), path.join(stagingDir, 'resources', 'THIRD_PARTY_NOTICES.txt'));
fs.copyFileSync(path.join(WORKSPACE, 'THIRD_PARTY_NOTICES.txt'), path.join(stagingDir, 'THIRD_PARTY_NOTICES.txt'));
fs.writeFileSync(path.join(stagingDir, 'resources', 'README.txt'),
  `Video Analyzer ${version} (Windows 11 x64)\n\n` +
  '主程序: VideoAnalyzer.exe\n维护程序 (安装/更新/修复/卸载): VideoAnalyzer-Maintenance.exe\n' +
  '运行数据默认保存在本目录 data/ 下（settings.json、字体库、FFmpeg 独立环境）。\n' +
  '维护程序默认以安全模式运行：不修改注册表、不写 HKCU 快捷方式，除非用户在界面中显式勾选授权。\n',
  'utf8',
);

const outZip = path.join(outDir, `VideoAnalyzer-${version}-payload.zip`);
const args = ['run', '-p', 'va-core', '--example', 'pack_payload', '--', 'pack', stagingDir, outZip, '--version', version];
if (sign) args.push('--key', path.join(keyDir, 'minisign.key'));

console.log(`==> Packing payload ${outZip} (signed=${sign}) ...`);
const code = spawnTool('cargo', args, { cwd: WORKSPACE });
if (code !== 0) process.exit(code);
