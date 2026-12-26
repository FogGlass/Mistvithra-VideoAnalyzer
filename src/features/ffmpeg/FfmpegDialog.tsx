import React, { useCallback, useEffect, useState } from 'react';
import { Modal } from '../../components/ui/Modal';
import { Icon } from '../../components/ui/Icon';
import { toast } from '../../components/ui/toastBus';
import { vaBridge } from '../../api/bridge';
import type { FfmpegProgress, FfmpegStatus } from '../../types/media';
import { formatCoreError } from '../../types/media';

interface Props {
  open: boolean;
  onClose: () => void;
  onStatusChange?: (st: FfmpegStatus) => void;
}

function fmtMB(bytes: number): string { return `${(bytes / 1e6).toFixed(2)} MB`; }
function fmtSpeed(bps: number): string {
  if (bps >= 1e6) return `${(bps / 1e6).toFixed(2)} MB/s`;
  return `${(bps / 1e3).toFixed(0)} KB/s`;
}

const SHA_LABEL: Record<string, { text: string; kind: string }> = {
  pending: { text: '未开始', kind: '' },
  checking: { text: '校验中', kind: 'info' },
  passed: { text: '已通过', kind: 'ok' },
  failed: { text: '校验失败', kind: 'alert' },
};

export function FfmpegDialog({ open, onClose, onStatusChange }: Props) {
  const [status, setStatus] = useState<FfmpegStatus>({ installed: false, verifiedOk: false, selfTestPassed: false });
  const [prog, setProg] = useState<FfmpegProgress | null>(null);
  const [running, setRunning] = useState(false);
  const [directNoProxy, setDirectNoProxy] = useState(false);
  const [docs, setDocs] = useState<Array<[string, string]>>([]);
  const [selectedDoc, setSelectedDoc] = useState(0);
  const [showLicenses, setShowLicenses] = useState(false);

  const refreshStatus = useCallback(async () => {
    const st = await vaBridge.getFfmpegStatus();
    setStatus(st);
    onStatusChange?.(st);
    const r = await vaBridge.ffmpegIsRunning();
    setRunning(r);
    return st;
  }, [onStatusChange]);

  useEffect(() => {
    if (!open) return;
    void refreshStatus();
    void vaBridge.readFfmpegLicenseDocs().then(setDocs).catch(() => {});
  }, [open, refreshStatus]);

  useEffect(() => {
    let un1: (() => void) | undefined;
    let disposed = false;
    (async () => {
      un1 = await vaBridge.onEvent<FfmpegProgress>('ffmpeg-progress', (p) => {
        setProg(p);
        if (p.stage === 'downloading') setRunning(true);
        if (['completed', 'failed', 'cancelled'].includes(p.stage)) {
          setRunning(false);
          void vaBridge.getFfmpegStatus().then((st) => {
            setStatus(st);
            onStatusChange?.(st);
          });
        }
      });
    })();
    return () => {
      disposed = true;
      if (un1) un1();
    };
  }, [onStatusChange]);

  const startDownload = async (cleanRestart: boolean) => {
    try {
      setRunning(true);
      await vaBridge.startFfmpegDownload({ cleanRestart, directNoProxy });
    } catch (e) {
      setRunning(false);
      toast(formatCoreError(e));
    }
  };

  const cancelDownload = async () => {
    await vaBridge.cancelFfmpegDownload();
    toast('已发送取消请求，正在停止当前网络/解压任务…');
  };

  const stage = prog?.stage || (status.installed ? 'completed' : 'idle');
  const shaState = SHA_LABEL[prog?.sha256Status || (status.installed ? 'passed' : 'pending')] || SHA_LABEL.pending;

  const isErr = stage === 'failed';
  const isCancelled = stage === 'cancelled';
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!running) return;
    const t0 = Date.now() - elapsedSec * 1000;
    const id = window.setInterval(() => setElapsedSec(Math.floor((Date.now() - t0) / 1000)), 1000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, stage]);

  const failStageLabel = (() => {
    const msg = `${prog?.message || ''} ${prog?.error?.message || ''}`;
    if (prog?.sha256Status === 'failed' || msg.includes('SHA256') || msg.includes('CHECKSUM')) return 'SHA256 校验阶段失败';
    if (stage === 'failed' && (msg.includes('解压') || msg.includes('EXTRACT'))) return '安全解压阶段失败';
    if (msg.includes('自检') || msg.includes('SELFTEST')) return '二进制自检阶段失败';
    return '任务未完成';
  })();

  return (
    <Modal
      open={open}
      title="FFmpeg 独立运行环境"
      onClose={onClose}
      large
      badge={<span className="va-badge va-badge--info">软件私有管理 · 不碰系统 PATH</span>}
      footer={
        <>
          <span className="modal-footer-hint">SHA256 未通过前绝不解压或执行；关闭弹窗后任务在后台继续</span>
          {running && <button className="va-btn va-btn-danger-outline" type="button" onClick={() => void cancelDownload()}>取消任务</button>}
          <button className="va-btn" type="button" onClick={onClose}>{running ? '后台继续 / 关闭弹窗' : '关闭'}</button>
          {!running && (
            <button className="va-btn va-btn-primary" type="button" onClick={() => void startDownload(false)}>
              {status.installed ? '检查更新 / 重新下载' : (isErr || isCancelled) ? '继续断点下载' : '下载 Release Full Static'}
            </button>
          )}
        </>
      }
    >
      <div className="ff-head-row">
        <div className="ff-head-left">
          <span className={`va-dot ${status.installed ? 'va-dot--ok' : running ? 'va-dot--info' : 'va-dot--caution'}`} />
          <strong className="ff-title-text">
            {status.installed && !running ? `已就绪：${status.version || '未知版本'}` : running ? '正在安装独立 FFmpeg…' : isErr ? '上次任务失败' : '尚未安装独立 FFmpeg'}
          </strong>
        </div>
        <div className="ff-head-actions">
          <span className={`va-badge ${status.installed && status.selfTestPassed ? 'va-badge--ok' : 'va-badge--caution'}`}>
            {status.installed && status.selfTestPassed ? '自检通过' : status.installed ? '待验证' : '未就绪'}
          </span>
          <button className="va-btn va-btn-sm" type="button" onClick={() => void refreshStatus()}>刷新状态</button>
        </div>
      </div>

      <div className="ledger-row"><span className="lk">构建来源</span><span className="lv">ffmpeg.org/download.html → gyan.dev Release Full Static (.7z)</span></div>
      <div className="ledger-row"><span className="lk">运行目录</span><span className="lv va-mono ff-path-text">{status.binDir || '…/data/ffmpeg/bin（未安装）'}</span></div>
      <div className="ledger-row"><span className="lk">许可证</span><span className="lv">{status.license || 'GPL-3.0（官方静态构建 GPLv3，见发布页）'}</span></div>

      {isErr && (
        <div className="inline-error" style={{ marginBottom: 12 }} data-testid="ffmpeg-error-banner">
          <strong>{failStageLabel}</strong>
          <div style={{ marginTop: 4 }}>{prog?.error?.message || prog?.message || '任务失败，请重试'}</div>
          <div className="va-subtle" style={{ marginTop: 4, fontSize: 12 }}>已通过官方 SHA256 校验的本地下载归档已保留时，点击底部「继续断点下载 / 重试」会直接复用，无需重新下载 75 MB 安装包。</div>
        </div>
      )}

      {!status.installed && (
        <div className="inline-info-box">
          <strong>为什么需要自己下载？</strong> 软件只使用本目录中经过 SHA256 校验并通过解码自检的独立 FFmpeg，不依赖、不调用也不修改你电脑里已有的任何 FFmpeg，也不修改 PATH。
          <div className="ff-options-row">
            <label className="va-check"><input type="checkbox" checked={directNoProxy} onChange={(e) => setDirectNoProxy(e.target.checked)} /><span>绕过系统/环境代理直连下载</span></label>
            {!running && !status.installed && <button className="va-btn va-btn-primary va-btn-sm" type="button" onClick={() => void startDownload(false)}>立即下载官方构建</button>}
          </div>
        </div>
      )}

      <div className="ff-stage-block">
        <div className="ff-stage-head">
          <span><span className="va-mono va-subtle">01</span> 下载构建包</span>
          {running && stage === 'downloading'
            ? <span className="va-badge va-badge--info">下载中 {prog?.percent != null ? `${prog.percent.toFixed(1)}%` : ''}</span>
            : status.installed || prog?.sha256Status === 'passed' || stage === 'verifying' ? <span className="va-badge va-badge--ok">已完成</span>
            : isCancelled && prog && prog.downloadedBytes > 0 ? <span className="va-badge va-badge--caution">已暂停</span>
            : <span className="va-badge">待开始</span>}
        </div>
        <div className="va-progress"><div className="va-progress__bar" style={{ width: `${stage === 'downloading' ? (prog?.percent ?? 0) : (status.installed || (stage !== 'idle' && stage !== 'failed') ? 100 : 0)}%` }} /></div>
        <div className="ff-stage-meta">
          <span>{prog && prog.downloadedBytes > 0 ? `${fmtMB(prog.downloadedBytes)} / ${prog.totalBytes ? fmtMB(prog.totalBytes) : fmtMB(prog.downloadedBytes)}` : status.installed ? '本地构建已就绪' : '支持 HTTP Range 断点续传'}</span>
          <span className="va-mono">{stage === 'downloading' && prog ? fmtSpeed(prog.speedBps) : ''}</span>
        </div>
      </div>

      <div className="ff-stage-block">
        <div className="ff-stage-head">
          <span><span className="va-mono va-subtle">02</span> SHA256 完整性校验</span>
          <span className={`va-badge${shaState.kind ? ` va-badge--${shaState.kind}` : ''}`}>{shaState.text}</span>
        </div>
        <div className={`va-progress${prog?.sha256Status === 'checking' && stage === 'sha256' ? ' is-indeterminate' : ''}`}>
          <div className="va-progress__bar" style={{ width: `${prog?.sha256Status === 'passed' || status.installed ? 100 : prog?.sha256Status === 'failed' ? 100 : 0}%` }} />
        </div>
        <div className="ff-stage-meta"><span>{status.archiveSha256 ? `归档哈希：${status.archiveSha256.slice(0, 18)}…` : '哈希值实时解析自官方 .sha256 文件'}</span></div>
        {isErr && prog?.sha256Status === 'failed' && <div className="va-field__error" style={{ marginTop: 6 }}>SHA256 校验失败：已删除坏包，不会进入解压阶段。请点击下方重新下载。</div>}
        {isErr && prog?.error && prog.sha256Status !== 'failed' && <div className="va-field__error" style={{ marginTop: 6 }}>{prog.error.message}</div>}
        {isCancelled && <div className="va-subtle" style={{ marginTop: 6, fontSize: 12 }}>{prog?.message || '已取消。已下载部分保留在断点缓存，可点击继续断点下载。'}</div>}
      </div>

      <div className="ff-stage-block">
        <div className="ff-stage-head">
          <span><span className="va-mono va-subtle">03</span> 安全解压（防路径穿越 / 压缩炸弹）</span>
          {stage === 'extracting'
            ? <span className="va-badge va-badge--info">解压中 {prog?.percent != null ? `${prog.percent.toFixed(1)}%` : ''}</span>
            : ['verifying', 'completed'].includes(stage) || (status.installed && !isErr) ? <span className="va-badge va-badge--ok">已完成</span>
            : isErr && prog?.sha256Status === 'passed' ? <span className="va-badge va-badge--alert">解压未完成</span>
            : <span className="va-badge">未解锁</span>}
        </div>
        <div className={`va-progress${stage === 'extracting' && prog?.percent == null ? ' is-indeterminate' : ''}`}>
          <div className="va-progress__bar" style={{ width: `${status.installed || ['verifying', 'completed'].includes(stage) ? 100 : stage === 'extracting' ? (prog?.percent ?? 0) : 0}%` }} />
        </div>
        <div className="ff-stage-meta">
          <span>{stage === 'extracting' && prog ? (prog.message || `已解压 ${fmtMB(prog.extractedBytes)} · ${prog.filesExtracted} 个文件`) : 'SHA256 通过前保持锁定；解压后字节来自归档头精确总字节，非估算'}</span>
          <span className="va-mono">{stage === 'extracting' && running ? `已用时 ${Math.floor(elapsedSec / 60)} 分 ${elapsedSec % 60} 秒（持续运行中）` : ''}</span>
        </div>
      </div>

      <div className="ff-stage-block">
        <div className="ff-stage-head">
          <span><span className="va-mono va-subtle">04</span> 二进制存在性与基本功能自检</span>
          {status.installed && status.selfTestPassed && !isErr ? <span className="va-badge va-badge--ok">通过</span> : stage === 'verifying' ? <span className="va-badge va-badge--info">验证中</span> : isErr && stage === 'failed' && !prog?.error?.message?.includes('解压') && prog?.sha256Status === 'passed' ? <span className="va-badge va-badge--alert">见上方失败说明</span> : <span className="va-badge">未执行</span>}
        </div>
        <div className="ff-stage-meta"><span>检查 ffmpeg.exe / ffprobe.exe · -version · 真实 WAV 解码与探测测试 · 记录二进制 SHA256</span></div>
      </div>

      {status.installed && (
        <div className="ff-options-row" style={{ justifyContent: 'space-between', marginTop: 12 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {!running && <button className="va-btn va-btn-sm" type="button" onClick={() => void startDownload(false)}>继续断点 / 续传下载</button>}
            {!running && <button className="va-btn va-btn-sm" type="button" onClick={() => void startDownload(true)}>删除缓存重新下载</button>}
          </div>
          <button className="va-btn va-btn-sm va-btn-ghost" type="button" onClick={() => {
            setShowLicenses(!showLicenses);
            void vaBridge.readFfmpegLicenseDocs().then(setDocs);
          }}>{showLicenses ? '收起许可证' : '查看许可证与第三方声明'}</button>
        </div>
      )}
      {isErr && !running && (
        <div className="ff-options-row" style={{ marginTop: 10 }}>
          <button className="va-btn va-btn-sm" type="button" onClick={() => void startDownload(false)}>保留断点续传重试</button>
          <button className="va-btn va-btn-sm va-btn-primary" type="button" onClick={() => void startDownload(true)}>删除缓存重新下载（整包重下）</button>
        </div>
      )}

      {showLicenses && (
        <div className="license-viewer">
          <div className="insp-group-head"><span>许可证与版权文件</span><span className="insp-group-hint">GPLv3 及包内第三方库说明</span></div>
          {docs.length === 0 ? (
            <p className="va-subtle">安装归档解包后，包内 README/许可证文本会保存在 data/ffmpeg/licenses。FFmpeg Release Full Static 由 gyan.dev 构建并以 GPLv3 分发，源码对应 commit 与发布页链接记录于 version.json。</p>
          ) : (
            <>
              <div className="va-segmented" style={{ marginBottom: 8, flexWrap: 'wrap', height: 'auto' }}>
                {docs.map(([name], i) => <button key={name} type="button" className="va-segmented__item" aria-pressed={selectedDoc === i} onClick={() => setSelectedDoc(i)}>{name}</button>)}
              </div>
              <pre className="csv-preview va-mono va-scroll" style={{ height: 200 }}>{docs[selectedDoc]?.[1] || ''}</pre>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
