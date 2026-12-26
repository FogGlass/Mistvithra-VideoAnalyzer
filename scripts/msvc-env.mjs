import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const WORKSPACE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CARGO_HOME_DIR = path.join(WORKSPACE, '.cache', 'cargo-home');
export const CARGO_TARGET_DIR = path.join(WORKSPACE, 'target');
export const PNPM_STORE_DIR = path.join(WORKSPACE, '.cache', 'pnpm-store');
export const LOCAL_TOOL_TMP = path.join(WORKSPACE, '.tmp', 'tool-tmp');
export const PNPM_BIN = path.join(WORKSPACE, '.tools', 'pnpm', 'node_modules', 'pnpm', 'bin', 'pnpm.mjs');

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
  return p;
}

export function findToolchain() {
  const rustupHome = process.env.RUSTUP_HOME || path.join(os.homedir(), '.rustup');
  const rustupToolchains = path.join(rustupHome, 'toolchains');
  const preferred = ['1.98.1-x86_64-pc-windows-msvc', 'stable-x86_64-pc-windows-msvc'];
  const candidates = fs.existsSync(rustupToolchains)
    ? [...preferred, ...fs.readdirSync(rustupToolchains)]
    : preferred;
  for (const name of candidates) {
    const dir = path.join(rustupToolchains, name);
    const rustc = path.join(dir, 'bin', 'rustc.exe');
    const cargo = path.join(dir, 'bin', 'cargo.exe');
    if (fs.existsSync(rustc) && fs.existsSync(cargo)) return { name, dir, rustc, cargo };
  }
  throw new Error('MSVC Rust toolchain not found under rustup toolchains.');
}

export function findVcvars64() {
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat',
    'C:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\VC\\Auxiliary\\Build\\vcvars64.bat',
    'C:\\Program Files\\Microsoft Visual Studio\\2022\\Professional\\VC\\Auxiliary\\Build\\vcvars64.bat',
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw new Error('vcvars64.bat not found; MSVC 2022 Build Tools required.');
  return found;
}

let cachedEnv = null;
export function getMsvcEnv() {
  if (cachedEnv) return cachedEnv;
  const tc = findToolchain();
  ensureDir(CARGO_HOME_DIR);
  ensureDir(CARGO_TARGET_DIR);
  ensureDir(PNPM_STORE_DIR);
  ensureDir(LOCAL_TOOL_TMP);

  // Cargo config lives ONLY inside our E-drive CARGO_HOME.
  const cargoConfig = path.join(CARGO_HOME_DIR, 'config.toml');
  if (!fs.existsSync(cargoConfig)) {
    fs.writeFileSync(cargoConfig, '[http]\ncheck-revoke = false\n', 'utf8');
  }

  // Build MSVC environment directly from directory layout so we never invoke reg.exe
  // (blocked by sandbox policy) and never run vcvars.bat side effects.
  const vsRoot = 'C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools';
  const msvcBase = path.join(vsRoot, 'VC', 'Tools', 'MSVC');
  const sdkBase = 'C:\\Program Files (x86)\\Windows Kits\\10';
  const pickVersion = (base) => {
    const versions = fs.readdirSync(base).filter((v) => /^\d+(\.\d+)+$/.test(v));
    versions.sort((a, b) => {
      const pa = a.split('.').map(Number);
      const pb = b.split('.').map(Number);
      for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
        const d = (pb[i] || 0) - (pa[i] || 0);
        if (d !== 0) return d;
      }
      return 0;
    });
    return path.join(base, versions[0]);
  };
  const msvcDir = pickVersion(msvcBase);
  const sdkVersionDir = pickVersion(path.join(sdkBase, 'Include'));
  const sdkLibVersion = path.basename(sdkVersionDir);
  const sdkVerRoot = path.join(sdkBase, 'Lib', sdkLibVersion);

  const msvcBin = path.join(msvcDir, 'bin', 'Hostx64', 'x64');
  const clExe = path.join(msvcBin, 'cl.exe');
  const libExe = path.join(msvcBin, 'lib.exe');
  if (!fs.existsSync(clExe) || !fs.existsSync(libExe)) {
    throw new Error(`MSVC compiler/linker tools missing under ${msvcBin}`);
  }
  const includes = [
    path.join(msvcDir, 'include'),
    path.join(sdkVersionDir, 'ucrt'),
    path.join(sdkVersionDir, 'shared'),
    path.join(sdkVersionDir, 'um'),
    path.join(sdkVersionDir, 'winrt'),
  ].join(';');
  const libs = [
    path.join(msvcDir, 'lib', 'x64'),
    path.join(sdkVerRoot, 'ucrt', 'x64'),
    path.join(sdkVerRoot, 'um', 'x64'),
  ].join(';');

  const mergedPath = [
    path.join(tc.dir, 'bin'),
    path.join(WORKSPACE, 'node_modules', '.bin'),
    msvcBin,
    path.join(sdkBase, 'bin', sdkLibVersion, 'x64'),
    process.env.PATH || '',
  ].join(path.delimiter);

  cachedEnv = {
    ...process.env,
    INCLUDE: includes,
    LIB: libs,
    CC: clExe,
    CXX: clExe,
    AR: libExe,
    CC_x86_64_pc_windows_msvc: clExe,
    AR_x86_64_pc_windows_msvc: libExe,
    Path: mergedPath,
    PATH: mergedPath,
    TEMP: LOCAL_TOOL_TMP,
    TMP: LOCAL_TOOL_TMP,
    TMPDIR: LOCAL_TOOL_TMP,
    CARGO_HOME: CARGO_HOME_DIR,
    CARGO_TARGET_DIR,
    CARGO: tc.cargo,
    RUSTC: tc.rustc,
    RUSTUP_HOME: process.env.RUSTUP_HOME || path.join(os.homedir(), '.rustup'),
    RUSTUP_TOOLCHAIN: tc.name,
    npm_config_cache: path.join(WORKSPACE, '.cache', 'npm'),
    NPM_CONFIG_CACHE: path.join(WORKSPACE, '.cache', 'npm'),
    PNPM_HOME: path.join(WORKSPACE, '.tools', 'pnpm-home'),
    PNPM_STORE_DIR,
    XDG_CACHE_HOME: path.join(WORKSPACE, '.cache', 'xdg-cache'),
    XDG_DATA_HOME: path.join(WORKSPACE, '.cache', 'xdg-data'),
    XDG_STATE_HOME: path.join(WORKSPACE, '.cache', 'xdg-state'),
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.schannelCheckRevoke',
    GIT_CONFIG_VALUE_0: 'false',
  };
  return cachedEnv;
}

export function spawnTool(tool, args, options = {}) {
  const env = { ...getMsvcEnv(), ...(options.env || {}) };
  const nodeExe = process.execPath;
  let command;
  let fullArgs;
  if (tool === 'cargo') {
    command = env.CARGO;
    fullArgs = args;
  } else if (tool === 'rustc') {
    command = env.RUSTC;
    fullArgs = args;
  } else if (tool === 'pnpm') {
    command = nodeExe;
    fullArgs = [PNPM_BIN, '--store-dir', PNPM_STORE_DIR, ...args];
  } else if (tool === 'tauri') {
    command = nodeExe;
    fullArgs = [path.join(WORKSPACE, 'node_modules', '@tauri-apps', 'cli', 'tauri.js'), ...args];
  } else if (tool === 'node') {
    command = nodeExe;
    fullArgs = args;
  } else {
    command = tool;
    fullArgs = args;
  }
  const { env: _ignoredPartialEnv, stdio, ...restOptions } = options;
  const r = spawnSync(command, fullArgs, { cwd: WORKSPACE, stdio: stdio || 'inherit', windowsHide: true, ...restOptions, env });
  if (r.error) throw r.error;
  return r.status === null ? 1 : r.status;
}
