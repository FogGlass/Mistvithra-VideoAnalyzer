import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import type {
  AppSettings, CustomFont, FfmpegProgress, FfmpegStatus, FontPreferences, FrameAnalysisResult,
  IntervalStats, PeakItem, PathsInfo, SessionSummary, ViewSeriesResponse,
} from '../types/media';
import { DEFAULT_FONT_PREFS } from '../fonts/fontLogic';
import { loadCustomFontFace } from '../fonts/fontRuntime';

export const isTauriRuntime: boolean = typeof window !== 'undefined' && Boolean((window as unknown as Record<string, unknown>).__TAURI_INTERNALS__);

export type Unsubscribe = () => void;

export async function onBridgeEvent<T>(event: string, handler: (payload: T) => void): Promise<Unsubscribe> {
  if (isTauriRuntime) {
    const unlisten = await listen<T>(event, (e) => handler(e.payload));
    return () => { unlisten(); };
  }
  const listener = (e: Event) => handler((e as CustomEvent<T>).detail);
  window.addEventListener(`va-bridge:${event}`, listener);
  return () => window.removeEventListener(`va-bridge:${event}`, listener);
}

// Browser-only fallback local font store (explicitly preview-only; analysis never faked).
const LS_SETTINGS = 'va.browser.settings.v1';
const LS_FONTS = 'va.browser.fonts.v1';

function readLs<T>(key: string, fallback: T): T {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) as T : fallback; } catch { return fallback; }
}
function writeLs(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* quota */ }
}
function defaultBrowserSettings(): AppSettings {
  return {
    theme: 'dark', fonts: { ui: { ...DEFAULT_FONT_PREFS.ui }, cjk: { ...DEFAULT_FONT_PREFS.cjk }, mono: { ...DEFAULT_FONT_PREFS.mono } },
    recentFiles: [], bucketWidthSec: 1, showAreaFill: false, yLogScale: false,
  };
}
function bytesToB64(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
async function sha256HexBrowser(buf: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(hash)).map((x) => x.toString(16).padStart(2, '0')).join('');
}
function pickFilesBrowser(accept: string): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = true;
    input.style.display = 'none';
    document.body.appendChild(input);
    input.onchange = () => { resolve(Array.from(input.files || [])); input.remove(); };
    input.oncancel = () => { resolve([]); input.remove(); };
    input.click();
  });
}

function noBackend(): never {
  throw { code: 'BROWSER_NO_BACKEND', message: '当前在纯浏览器预览模式打开，未连接 Rust / 独立 FFmpeg 后端；不会生成任何伪造分析曲线。请运行 Windows 程序包中的 VideoAnalyzer.exe。' };
}

export interface VaBridge {
  readonly isTauri: boolean;
  getSettings(): Promise<AppSettings>;
  saveSettings(s: AppSettings): Promise<AppSettings>;
  updateTheme(theme: string): Promise<AppSettings>;
  clearRecentFiles(): Promise<AppSettings>;
  saveFontPreferences(p: FontPreferences): Promise<AppSettings>;
  listSystemFonts(): Promise<string[]>;
  listCustomFonts(): Promise<CustomFont[]>;
  importFontFromPath(path: string, label?: string): Promise<CustomFont>;
  importFontsInteractive(): Promise<CustomFont[]>;
  readCustomFontBase64(id: string): Promise<string>;
  deleteCustomFont(id: string): Promise<CustomFont[]>;
  getFfmpegStatus(): Promise<FfmpegStatus>;
  ffmpegIsRunning(): Promise<boolean>;
  startFfmpegDownload(opts?: { cleanRestart?: boolean; directNoProxy?: boolean }): Promise<boolean>;
  cancelFfmpegDownload(): Promise<boolean>;
  readFfmpegLicenseDocs(): Promise<Array<[string, string]>>;
  startAnalysis(args: { jobId: string; filePath: string; basis?: string; videoStreamIndex?: number; audioStreamIndex?: number }): Promise<string>;
  cancelAnalysis(jobId: string): Promise<boolean>;
  getSessionSummary(jobId: string): Promise<SessionSummary>;
  listCachedSessions(): Promise<Array<{ jobId: string; summary: SessionSummary }>>;
  getViewBuckets(args: { jobId: string; startSec: number; endSec: number; bucketSec: number; videoStreamIndex?: number; audioStreamIndex?: number }): Promise<ViewSeriesResponse>;
  getIntervalStats(args: { jobId: string; startSec: number; endSec: number; bucketSec: number; videoStreamIndex?: number; audioStreamIndex?: number }): Promise<IntervalStats>;
  getPeaks(args: { jobId: string; kind: string; startSec: number; endSec: number; bucketSec: number; limit?: number; videoStreamIndex?: number; audioStreamIndex?: number; metricTotal?: boolean }): Promise<PeakItem[]>;
  startFrameScan(args: { frameJobId: string; sessionJobId: string; videoStreamIndex?: number }): Promise<string>;
  cancelFrameScan(frameJobId: string): Promise<boolean>;
  getFrameResult(sessionJobId: string): Promise<FrameAnalysisResult | null>;
  exportAnalysis(args: { jobId: string; format: 'csv' | 'json'; startSec: number; endSec: number; bucketSec: number; videoStreamIndex?: number; audioStreamIndex?: number; targetPath: string }): Promise<string>;
  getPathsInfo(): Promise<PathsInfo>;
  openMaintenanceTool(opts: { mode: 'install' | 'update' | 'repair' | 'uninstall'; payloadZip?: string; payloadSha256?: string }): Promise<boolean>;
  exitApplication(): Promise<void>;
  pickVideoFiles(): Promise<string[]>;
  pickExportPath(defaultPath: string, ext: 'csv' | 'json'): Promise<string | null>;
  onEvent<T>(event: string, handler: (p: T) => void): Promise<Unsubscribe>;
  onDragDropPaths(handler: (paths: string[]) => void): Promise<Unsubscribe>;
}

export const vaBridge: VaBridge = {
  isTauri: isTauriRuntime,

  async getSettings() {
    return isTauriRuntime ? invoke<AppSettings>('get_settings') : readLs(LS_SETTINGS, defaultBrowserSettings());
  },
  async saveSettings(s) {
    if (isTauriRuntime) return invoke<AppSettings>('save_settings', { settings: s });
    writeLs(LS_SETTINGS, s);
    return s;
  },
  async updateTheme(theme) {
    if (isTauriRuntime) return invoke<AppSettings>('update_theme', { theme });
    const s = { ...readLs<AppSettings>(LS_SETTINGS, defaultBrowserSettings()), theme };
    writeLs(LS_SETTINGS, s);
    return s;
  },
  async clearRecentFiles() {
    if (isTauriRuntime) return invoke<AppSettings>('clear_recent_files');
    const s = { ...readLs<AppSettings>(LS_SETTINGS, defaultBrowserSettings()), recentFiles: [] };
    writeLs(LS_SETTINGS, s);
    return s;
  },
  async saveFontPreferences(p) {
    if (isTauriRuntime) return invoke<AppSettings>('save_font_preferences', { prefs: p });
    const s = { ...readLs<AppSettings>(LS_SETTINGS, defaultBrowserSettings()), fonts: p };
    writeLs(LS_SETTINGS, s);
    return s;
  },
  async listSystemFonts() {
    return isTauriRuntime ? invoke<string[]>('list_system_fonts') : ['Segoe UI', 'Microsoft YaHei UI', 'Consolas', 'Cascadia Mono', 'Arial', 'SimHei', 'SimSun', 'DengXian'];
  },
  async listCustomFonts() {
    if (isTauriRuntime) return invoke<CustomFont[]>('list_custom_fonts');
    return readLs<CustomFont[]>(LS_FONTS, []);
  },
  async importFontFromPath(path, label) {
    if (!isTauriRuntime) noBackend();
    return invoke<CustomFont>('import_font_file', { path, label: label ?? null });
  },
  async importFontsInteractive() {
    if (isTauriRuntime) {
      const sel = await open({ multiple: true, filters: [{ name: '字体文件 (TTF/OTF/TTC/WOFF/WOFF2)', extensions: ['ttf', 'otf', 'ttc', 'woff', 'woff2'] }] });
      const paths = typeof sel === 'string' ? [sel] : Array.isArray(sel) ? sel : [];
      const out: CustomFont[] = [];
      for (const p of paths) {
        out.push(await invoke<CustomFont>('import_font_file', { path: p, label: null }));
      }
      return out;
    }
    // Real font import in browser preview via FontFace + localStorage bytes.
    const files = await pickFilesBrowser('.ttf,.otf,.ttc,.woff,.woff2');
    const existing = readLs<Array<CustomFont & { __b64?: string }>>(LS_FONTS, []);
    const added: CustomFont[] = [];
    for (const f of files) {
      const buf = await f.arrayBuffer();
      if (buf.byteLength > 32 * 1024 * 1024) throw { code: 'FONT_ERROR', message: `${f.name} 超过 32MB 上限` };
      const sha = await sha256HexBrowser(buf);
      const id = sha.slice(0, 16);
      if (existing.some((e) => e.id === id)) continue;
      const ext = (f.name.split('.').pop() || 'ttf').toLowerCase();
      const cssFamily = `va-custom-${id}`;
      const face = new FontFace(cssFamily, buf);
      const loaded = await face.load();
      document.fonts.add(loaded);
      const cf: CustomFont = { id, cssFamily, family: f.name.replace(/\.[^.]+$/, ''), fileName: f.name, ext, sha256: sha, sizeBytes: buf.byteLength, importedAtUnix: Math.floor(Date.now() / 1000) };
      existing.push({ ...cf, __b64: bytesToB64(buf) });
      added.push(cf);
    }
    writeLs(LS_FONTS, existing);
    return added;
  },
  async readCustomFontBase64(id) {
    if (isTauriRuntime) return invoke<string>('read_custom_font_base64', { id });
    const all = readLs<Array<CustomFont & { __b64?: string }>>(LS_FONTS, []);
    const found = all.find((f) => f.id === id);
    if (!found || !found.__b64) throw new Error('自定义字体数据不存在');
    return found.__b64;
  },
  async deleteCustomFont(id) {
    if (isTauriRuntime) return invoke<CustomFont[]>('delete_custom_font', { id });
    const all = readLs<CustomFont[]>(LS_FONTS, []).filter((f) => f.id !== id);
    writeLs(LS_FONTS, all);
    return all;
  },

  async getFfmpegStatus() {
    if (isTauriRuntime) return invoke<FfmpegStatus>('get_ffmpeg_status');
    return { installed: false, verifiedOk: false, selfTestPassed: false };
  },
  async ffmpegIsRunning() {
    return isTauriRuntime ? invoke<boolean>('ffmpeg_is_running') : false;
  },
  async startFfmpegDownload(opts) {
    if (!isTauriRuntime) noBackend();
    return invoke<boolean>('start_ffmpeg_download', { cleanRestart: opts?.cleanRestart ?? false, directNoProxy: opts?.directNoProxy ?? false });
  },
  async cancelFfmpegDownload() {
    if (!isTauriRuntime) return false;
    return invoke<boolean>('cancel_ffmpeg_download');
  },
  async readFfmpegLicenseDocs() {
    if (!isTauriRuntime) return [];
    return invoke<Array<[string, string]>>('read_ffmpeg_license_docs');
  },

  async startAnalysis(a) {
    if (!isTauriRuntime) noBackend();
    return invoke<string>('start_analysis', {
      jobId: a.jobId, filePath: a.filePath, basis: a.basis ?? null,
      videoStreamIndex: a.videoStreamIndex ?? null, audioStreamIndex: a.audioStreamIndex ?? null,
    });
  },
  async cancelAnalysis(jobId) { if (!isTauriRuntime) return false; return invoke<boolean>('cancel_analysis', { jobId }); },
  async getSessionSummary(jobId) { if (!isTauriRuntime) noBackend(); return invoke<SessionSummary>('get_session_summary', { jobId }); },
  async listCachedSessions() { if (!isTauriRuntime) return []; return invoke<Array<{ jobId: string; summary: SessionSummary }>>('list_cached_sessions'); },
  async getViewBuckets(a) {
    if (!isTauriRuntime) noBackend();
    return invoke<ViewSeriesResponse>('get_view_buckets', {
      jobId: a.jobId, startSec: a.startSec, endSec: a.endSec, bucketSec: a.bucketSec,
      videoStreamIndex: a.videoStreamIndex ?? null, audioStreamIndex: a.audioStreamIndex ?? null,
    });
  },
  async getIntervalStats(a) {
    if (!isTauriRuntime) noBackend();
    return invoke<IntervalStats>('get_interval_stats', {
      jobId: a.jobId, startSec: a.startSec, endSec: a.endSec, bucketSec: a.bucketSec,
      videoStreamIndex: a.videoStreamIndex ?? null, audioStreamIndex: a.audioStreamIndex ?? null,
    });
  },
  async getPeaks(a) {
    if (!isTauriRuntime) noBackend();
    return invoke<PeakItem[]>('get_peaks', {
      jobId: a.jobId, kind: a.kind, startSec: a.startSec, endSec: a.endSec, bucketSec: a.bucketSec,
      limit: a.limit ?? 12, videoStreamIndex: a.videoStreamIndex ?? null, audioStreamIndex: a.audioStreamIndex ?? null, metricTotal: a.metricTotal ?? false,
    });
  },
  async startFrameScan(a) {
    if (!isTauriRuntime) noBackend();
    return invoke<string>('start_frame_scan', { frameJobId: a.frameJobId, sessionJobId: a.sessionJobId, videoStreamIndex: a.videoStreamIndex ?? null });
  },
  async cancelFrameScan(frameJobId) { if (!isTauriRuntime) return false; return invoke<boolean>('cancel_frame_scan', { frameJobId }); },
  async getFrameResult(sessionJobId) { if (!isTauriRuntime) return null; return invoke<FrameAnalysisResult | null>('get_frame_result', { sessionJobId }); },
  async exportAnalysis(a) {
    if (!isTauriRuntime) noBackend();
    return invoke<string>('export_analysis', {
      jobId: a.jobId, format: a.format, startSec: a.startSec, endSec: a.endSec, bucketSec: a.bucketSec,
      videoStreamIndex: a.videoStreamIndex ?? null, audioStreamIndex: a.audioStreamIndex ?? null, targetPath: a.targetPath,
    });
  },
  async getPathsInfo() {
    if (isTauriRuntime) return invoke<PathsInfo>('get_paths_info');
    return { dataDir: '（浏览器预览模式，无后端目录）', settingsFile: '', exportsDir: '', ffmpegDir: '', fontLibraryDir: '', exeDir: '' };
  },
  async openMaintenanceTool(opts) {
    if (!isTauriRuntime) noBackend();
    return invoke<boolean>('open_maintenance_tool', {
      mode: opts.mode,
      payloadZip: opts.payloadZip ?? null,
      payloadSha256: opts.payloadSha256 ?? null,
    });
  },
  async exitApplication() {
    if (isTauriRuntime) { await invoke('exit_application'); return; }
    window.close();
  },
  async pickVideoFiles() {
    if (isTauriRuntime) {
      const sel = await open({ multiple: true, filters: [{ name: '视频文件', extensions: ['mp4', 'mkv', 'mov', 'webm', 'avi', 'ts', 'm4v'] }] });
      return typeof sel === 'string' ? [sel] : Array.isArray(sel) ? sel : [];
    }
    const files = await pickFilesBrowser('video/*,.mp4,.mkv,.mov,.webm,.avi,.ts,.m4v');
    // Browser mode cannot read container with FFprobe — reject honestly rather than fabricating.
    if (files.length) noBackend();
    return [];
  },
  async pickExportPath(defaultPath, ext) {
    if (isTauriRuntime) {
      return await save({
        defaultPath,
        filters: [{ name: ext === 'csv' ? 'CSV 数据' : 'JSON 分析报告', extensions: [ext] }],
      });
    }
    return null;
  },
  onEvent: onBridgeEvent,
  async onDragDropPaths(handler) {
    if (isTauriRuntime) {
      const unlisten = await getCurrentWebview().onDragDropEvent((event) => {
        if (event.payload.type === 'drop') {
          handler(event.payload.paths || []);
        } else if (event.payload.type === 'over') {
          window.dispatchEvent(new CustomEvent('va-native-drag-over'));
        } else if (event.payload.type === 'leave') {
          window.dispatchEvent(new CustomEvent('va-native-drag-leave'));
        }
      });
      return () => { unlisten(); };
    }
    return () => {};
  },
};
