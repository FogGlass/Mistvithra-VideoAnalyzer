import React from 'react';
import { Icon } from '../components/ui/Icon';
import type { FfmpegProgress, InstallProgress } from './types';
import type { FfmpegStatus } from '../types/media';

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)} MB`;
  return `${(bytes / 1073741824).toFixed(2)} GB`;
}

export function formatSpeed(bps: number | null | undefined): string {
  if (!bps || bps <= 0) return '0 KB/s';
  return bps >= 1e6 ? `${(bps / 1e6).toFixed(2)} MB/s` : `${Math.round(bps / 1e3)} KB/s`;
}

export const INSTALL_PHASES = ['初始化', '检查系统环境', '准备文件', '安装主程序', '创建快捷方式', '完成安装'] as const;
const STAGE_INDEX: Record<string, number> = {
  init: 0,
  check_env: 1,
  prepare: 2,
  install_main: 3,
  shortcuts: 4,
  complete: 5,
};

export function ProgressBar({ percent, indeterminate, error }: { percent?: number | null; indeterminate?: boolean; error?: boolean }) {
  const val = Math.max(0, Math.min(100, percent ?? 0));
  const cls = `band-bar-track${indeterminate ? ' is-indeterminate' : ''}${error ? ' is-error' : ''}`;
  return (
    <div className={cls} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={indeterminate ? undefined : Math.round(val)}>
      <div className="band-bar-fill" style={{ '--va-band-pct': `${indeterminate ? 32 : val}%` } as React.CSSProperties} />
    </div>
  );
}

export function InstallPhaseGrid({ prog, done }: { prog: InstallProgress | null; done: boolean }) {
  const cur = done ? INSTALL_PHASES.length : prog ? (STAGE_INDEX[prog.stage] ?? 0) : -1;
  return (
    <div className="phase-grid">
      {INSTALL_PHASES.map((label, i) => {
        const cls = i < cur ? 'is-done' : i === cur ? 'is-current' : '';
        return (
          <div key={label} className={`phase-item ${cls}`}>
            {i < cur ? <Icon name="check" size={11} /> : <span className="va-mono">{i + 1}</span>}
            <span>{label}</span>
          </div>
        );
      })}
    </div>
  );
}

export function InstallSoftwareBand({ prog, done, error, title }: { prog: InstallProgress | null; done: boolean; error?: boolean; title: string }) {
  const pct = done ? 100 : prog?.percent ?? null;
  return (
    <div className="progress-band" data-testid="software-progress-band">
      <div className="band-head">
        <div className="band-title"><span className="band-marker" />{title}</div>
        {error
          ? <span className="va-badge va-badge--alert">未完成</span>
          : <span className="band-pct">{pct != null ? `${pct.toFixed(0)}%` : '待开始'}</span>}
      </div>
      <ProgressBar percent={pct} indeterminate={!done && !error && pct == null && Boolean(prog)} error={error} />
      <InstallPhaseGrid prog={prog} done={done} />
      {prog?.message && <div className="band-meta"><span>{prog.message}</span><span className="va-mono">{prog.filesTotal ? `${prog.filesDone}/${prog.filesTotal}` : ''}</span></div>}
    </div>
  );
}

export function ffmpegBandViewModel(opts: {
  enabled: boolean;
  prog: FfmpegProgress | null;
  finished: { ok: boolean; status: FfmpegStatus; error: { code: string; message: string } | null } | null;
}) {
  const { enabled, prog, finished } = opts;
  if (!enabled) {
    return { badgeText: '已跳过', badgeKind: '', pct: 0, indeterminate: false, error: false, text: '未选择随安装下载；可在应用内「工具 → FFmpeg 独立环境管理」随时下载', right: '—', shaLabel: '未开始', extractText: '' };
  }
  if (finished) {
    if (finished.ok) {
      return { badgeText: `就绪 ${finished.status.version || ''}`, badgeKind: 'ok', pct: 100, indeterminate: false, error: false, text: 'ffmpeg.exe / ffprobe.exe 存在 · 版本与解码自检通过', right: '已记录 version.json', shaLabel: '已通过', extractText: '完成' };
    }
    const cancelled = finished.error?.code === 'CANCELLED' || prog?.stage === 'cancelled';
    return {
      badgeText: cancelled ? '已取消' : '失败',
      badgeKind: cancelled ? 'caution' : 'alert',
      pct: prog?.percent ?? 0,
      indeterminate: false,
      error: !cancelled,
      text: finished.error ? `${finished.error.message}` : prog?.message || (cancelled ? 'FFmpeg 下载已取消 · 主程序不受影响' : 'FFmpeg 任务失败'),
      right: cancelled ? `已下载 ${formatBytes(prog?.downloadedBytes)}` : `SHA256：${prog?.sha256Status || 'unknown'}`,
      shaLabel: prog?.sha256Status === 'failed' ? '校验失败' : '未通过',
      extractText: '',
    };
  }
  if (!prog) {
    return { badgeText: '等待主程序完成', badgeKind: '', pct: 0, indeterminate: false, error: false, text: '软件安装完成后自动开始独立下载（ Release Full Static ）', right: 'SHA256：未开始', shaLabel: '未开始', extractText: '' };
  }
  const st = prog.stage;
  if (st === 'resolving') {
    return { badgeText: '解析官方源', badgeKind: 'info', pct: null, indeterminate: true, error: false, text: prog.message, right: '来源：www.gyan.dev', shaLabel: '未开始', extractText: '' };
  }
  if (st === 'downloading') {
    return {
      badgeText: `下载中 ${prog.percent != null ? `${prog.percent.toFixed(1)}%` : ''}`,
      badgeKind: 'info', pct: prog.percent, indeterminate: prog.percent == null, error: false,
      text: `已下载 ${formatBytes(prog.downloadedBytes)} / ${prog.totalBytes ? formatBytes(prog.totalBytes) : '解析中'} · ${formatSpeed(prog.speedBps)}`,
      right: 'SHA256：待下载后校验', shaLabel: '未开始', extractText: '',
    };
  }
  if (st === 'sha256') {
    return { badgeText: 'SHA256 校验中', badgeKind: 'info', pct: null, indeterminate: true, error: false, text: prog.message, right: '哈希来自官方发布页', shaLabel: '计算中', extractText: '' };
  }
  if (st === 'extracting') {
    return {
      badgeText: '安全解压中', badgeKind: 'info', pct: null, indeterminate: true, error: false,
      text: `${prog.message}（已解压 ${formatBytes(prog.extractedBytes)} · ${prog.filesExtracted} 个文件）`,
      right: 'SHA256：已通过', shaLabel: '已通过', extractText: formatBytes(prog.extractedBytes),
    };
  }
  if (st === 'verifying') {
    return { badgeText: '二进制自检中', badgeKind: 'info', pct: null, indeterminate: true, error: false, text: prog.message, right: 'SHA256：已通过', shaLabel: '已通过', extractText: formatBytes(prog.extractedBytes) };
  }
  if (st === 'completed') {
    return { badgeText: '就绪', badgeKind: 'ok', pct: 100, indeterminate: false, error: false, text: prog.message, right: '已记录 version.json', shaLabel: '已通过', extractText: formatBytes(prog.extractedBytes) };
  }
  return { badgeText: st, badgeKind: 'info', pct: prog.percent, indeterminate: prog.percent == null, error: false, text: prog.message, right: '', shaLabel: prog.sha256Status, extractText: '' };
}

export function FfmpegBand(props: {
  enabled: boolean;
  prog: FfmpegProgress | null;
  finished: { ok: boolean; status: FfmpegStatus; error: { code: string; message: string } | null } | null;
  running: boolean;
  onCancel?: () => void;
  onRetry?: (cleanRestart: boolean) => void;
  onSkipToDone?: () => void;
}) {
  const vm = ffmpegBandViewModel(props);
  const showActions = props.enabled && !props.running && (Boolean(props.finished && !props.finished.ok) || Boolean(props.prog));
  return (
    <div className="progress-band" data-testid="ffmpeg-progress-band">
      <div className="band-head">
        <div className="band-title"><span className="band-marker band-marker--ffmpeg" />FFmpeg 独立环境</div>
        <span className={`va-badge${vm.badgeKind ? ` va-badge--${vm.badgeKind}` : ''}`}>{vm.badgeText}</span>
      </div>
      <ProgressBar percent={vm.pct} indeterminate={vm.indeterminate} error={vm.error} />
      <div className="band-meta"><span>{vm.text}</span><code>{vm.right}</code></div>
      {props.enabled && (
        <div className="ff-metric-grid">
          <div className="ff-metric-cell"><div className="ff-metric-k">构建通道</div><div className="ff-metric-v">Release Full Static</div></div>
          <div className="ff-metric-cell"><div className="ff-metric-k">来源域</div><div className="ff-metric-v">gyan.dev</div></div>
          <div className="ff-metric-cell"><div className="ff-metric-k">SHA256</div><div className="ff-metric-v">{vm.shaLabel}</div></div>
        </div>
      )}
      {props.finished && !props.finished.ok && props.finished.error?.code === 'CHECKSUM_MISMATCH' && (
        <div className="inline-error">安全策略已拦截：SHA256 与官方值不符，损坏包已删除，绝不会进入解压或执行。可点击下方重试。</div>
      )}
      {showActions && (
        <div className="maint-band-actions">
          <button className="va-btn va-btn-sm" type="button" onClick={() => props.onRetry?.(false)}>保留断点续传重试</button>
          <button className="va-btn va-btn-sm" type="button" onClick={() => props.onRetry?.(true)}>删除缓存重新下载</button>
          {props.onSkipToDone && <button className="va-btn va-btn-sm va-btn-ghost" type="button" onClick={props.onSkipToDone}>稍后在应用内处理</button>}
        </div>
      )}
      {props.running && props.enabled && props.onCancel && (
        <div className="maint-band-actions">
          <button className="va-btn va-btn-sm" type="button" onClick={props.onCancel}>仅取消 FFmpeg 下载</button>
        </div>
      )}
    </div>
  );
}
