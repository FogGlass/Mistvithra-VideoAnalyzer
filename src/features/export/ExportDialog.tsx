import React, { useState } from 'react';
import { Modal } from '../../components/ui/Modal';
import { toast } from '../../components/ui/toastBus';
import { vaBridge } from '../../api/bridge';
import type { SessionSummary } from '../../types/media';
import { formatCoreError } from '../../types/media';
import { formatClock } from '../analysis/chartMath';

interface Props {
  open: boolean;
  onClose: () => void;
  summary: SessionSummary | null;
  sessionJobId: string | null;
  selection: { start: number; end: number } | null;
  viewRange: { start: number; end: number };
  bucketSec: number;
  videoStreamIndex?: number;
  audioStreamIndex?: number;
}

export function ExportDialog({ open, onClose, summary, sessionJobId, selection, viewRange, bucketSec, videoStreamIndex, audioStreamIndex }: Props) {
  const [format, setFormat] = useState<'csv' | 'json'>('csv');
  const [scope, setScope] = useState<'selection' | 'visible' | 'full'>('selection');
  const [busy, setBusy] = useState(false);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [customTarget, setCustomTarget] = useState<string | null>(null);

  const effScope = scope === 'selection' && !selection ? 'full' : scope;
  const s0 = effScope === 'selection' && selection ? selection.start : effScope === 'visible' ? viewRange.start : 0;
  const s1 = effScope === 'selection' && selection ? selection.end : effScope === 'visible' && viewRange.end > viewRange.start ? viewRange.end : summary?.durationSec ?? 0;

  React.useEffect(() => { setCustomTarget(null); }, [format, effScope, open, bucketSec]);

  const defaultTarget = async () => {
    const paths = await vaBridge.getPathsInfo();
    const base = summary?.metadata.fileName.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_') || 'analysis';
    return `${paths.exportsDir || ''}\\${base}_${effScope}_${bucketSec}s.${format}`;
  };

  const runExport = async (useSystemDialog: boolean) => {
    if (!summary || !sessionJobId) { toast('当前没有已完成的分析会话可导出'); return; }
    setBusy(true);
    setSavedPath(null);
    try {
      const defaultPath = await defaultTarget();
      let target = customTarget?.trim() || defaultPath;
      if (useSystemDialog) {
        const chosen = await vaBridge.pickExportPath(defaultPath, format);
        if (!chosen) { toast('已取消保存位置选择，未写入任何文件'); return; }
        target = chosen;
      }
      const out = await vaBridge.exportAnalysis({
        jobId: sessionJobId, format, startSec: s0, endSec: s1, bucketSec,
        videoStreamIndex, audioStreamIndex, targetPath: target,
      });
      setSavedPath(out);
      toast(`已导出真实分析数据：${out}`);
    } catch (e) {
      toast(formatCoreError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title="导出分析数据与报告"
      onClose={onClose}
      footer={
        <>
          <span className="modal-footer-hint">只写入你明确指定或确认的路径，绝不静默覆盖个人文件</span>
          <button className="va-btn" type="button" onClick={onClose}>关闭</button>
          <button className="va-btn" type="button" onClick={() => void runExport(true)} disabled={busy || !sessionJobId}>系统对话框另存为…</button>
          <button className="va-btn va-btn-primary" type="button" data-testid="btn-do-export" onClick={() => void runExport(false)} disabled={busy || !sessionJobId}>导出到指定路径</button>
        </>
      }
    >
      {!summary ? <p className="va-muted">尚未完成任何视频分析，暂无可导出的真实数据。</p> : (
        <>
          <div className="va-field">
            <span className="va-field__label">导出格式</span>
            <div className="va-segmented" style={{ alignSelf: 'flex-start' }}>
              <button type="button" className="va-segmented__item" aria-pressed={format === 'csv'} onClick={() => setFormat('csv')}>CSV（曲线桶数据 + 元数据）</button>
              <button type="button" className="va-segmented__item" aria-pressed={format === 'json'} onClick={() => setFormat('json')}>JSON（完整分析报告）</button>
            </div>
          </div>
          <div className="va-field" style={{ marginTop: 14 }}>
            <span className="va-field__label">导出范围</span>
            <div className="opt-stack">
              <label className="va-check"><input type="radio" name="exp-scope" checked={effScope === 'selection' && !!selection} disabled={!selection} onChange={() => setScope('selection')} /><span>当前选区（{selection ? `${formatClock(selection.start, 2)} – ${formatClock(selection.end, 2)}` : '未选择区间时不可用'}）</span></label>
              <label className="va-check"><input type="radio" name="exp-scope" checked={effScope === 'visible'} onChange={() => setScope('visible')} /><span>当前可视窗口（{formatClock(s0, 1)} – {formatClock(s1, 1)}）</span></label>
              <label className="va-check"><input type="radio" name="exp-scope" checked={effScope === 'full'} onChange={() => setScope('full')} /><span>全片时间轴（0 – {formatClock(summary.durationSec, 1)}）</span></label>
            </div>
          </div>
          <div className="ledger-row" style={{ marginTop: 12 }}><span className="lk">导出桶宽</span><span className="lv va-mono">{bucketSec} s</span></div>
          <div className="ledger-row"><span className="lk">视频流 / 音频流</span><span className="lv va-mono">V:{videoStreamIndex ?? '默认'} / {audioStreamIndex !== undefined ? `A:${audioStreamIndex}` : '不含音频'}</span></div>
          <div className="ledger-row"><span className="lk">时间基准</span><span className="lv">{summary.basis.toUpperCase()}</span></div>
          <div className="va-field" style={{ marginTop: 12 }}>
            <label className="va-field__label" htmlFor="export-target-input">保存路径（可直接输入/粘贴，或点「系统对话框另存为…」）</label>
            <input
              id="export-target-input"
              data-testid="export-target-input"
              className="va-input va-mono"
              placeholder="留空则使用默认路径：点击系统对话框另存为可查看默认路径"
              value={customTarget ?? ''}
              onChange={(e) => setCustomTarget(e.target.value)}
            />
          </div>
          {savedPath && (
            <div className="saved-path-box">
              <div className="va-subtle" style={{ marginBottom: 4 }}>已写入文件：</div>
              <code className="va-mono">{savedPath}</code>
            </div>
          )}
          <p className="modal-note">导出内容直接由 Rust 后端从完整精度聚合桶计算，CSV/JSON 内同时附带时间基准与桶宽说明；不会使用缩略抽稀显示点伪造均值。</p>
        </>
      )}
    </Modal>
  );
}
