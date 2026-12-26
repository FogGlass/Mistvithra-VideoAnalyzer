import React, { useCallback, useEffect, useState } from 'react';
import { Icon } from '../components/ui/Icon';
import { Modal } from '../components/ui/Modal';
import { formatCoreError } from '../types/media';
import { maintInvoke, needsDeleteConfirmation, onMaintEvent } from './maintBridge';
import type {
  InstallationSummary, MaintContext, MaintErrorEvent, UninstallCompletedEvent,
  UninstallProgress, UninstallReport,
} from './types';
import { ProgressBar, formatBytes } from './components';

const STEPS = ['选择移除内容', '确认与执行', '完成'];
const STAGE_ORDER = [
  { stage: 'closing_program', name: '正在关闭程序' },
  { stage: 'removing_program_files', name: '正在移除程序文件' },
  { stage: 'cleaning_shortcuts', name: '正在清理快捷方式' },
  { stage: 'processing_user_data', name: '正在处理用户数据' },
  { stage: 'completed', name: '卸载完成' },
];

function PathText({ text }: { text: string }) {
  const parts = text.split('\\');
  return (
    <>
      {parts.map((seg, i) => (
        <React.Fragment key={i}>{i > 0 && <>{'\\'}<wbr /></>}{seg}</React.Fragment>
      ))}
    </>
  );
}

interface Props {
  ctx: MaintContext;
  onBusyChange: (busy: boolean) => void;
}

export function UninstallFlow({ ctx, onBusyChange }: Props) {
  const [dir, setDir] = useState(ctx.installDir);
  const [overview, setOverview] = useState<InstallationSummary | null>(ctx.installation);
  const [overviewErr, setOverviewErr] = useState<string | null>(null);

  const [removeShortcuts, setRemoveShortcuts] = useState(true);
  const [removeFfmpeg, setRemoveFfmpeg] = useState(false);
  const [removeSettings, setRemoveSettings] = useState(false);
  const [removeRecords, setRemoveRecords] = useState(false);
  const [removeExports, setRemoveExports] = useState(false);
  const [removeCache, setRemoveCache] = useState(false);
  const [removeLogs, setRemoveLogs] = useState(false);
  const [allowSys, setAllowSys] = useState(false);

  const [page, setPage] = useState(0);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const [uProg, setUProg] = useState<UninstallProgress | null>(null);
  const [uReport, setUReport] = useState<UninstallReport | null>(null);
  const [uError, setUError] = useState<string | null>(null);
  const [needsHelperExit, setNeedsHelperExit] = useState(false);
  const [running, setRunning] = useState(false);

  useEffect(() => { onBusyChange(running || starting); }, [running, starting, onBusyChange]);

  // Query real installation categories and paths.
  useEffect(() => {
    const d = dir.trim();
    if (!d) { setOverview(null); return; }
    const t = window.setTimeout(() => {
      maintInvoke<InstallationSummary>('get_uninstall_overview', { installDir: d })
        .then((o) => { setOverview(o); setOverviewErr(null); })
        .catch((e) => { setOverview(null); setOverviewErr(formatCoreError(e)); });
    }, 200);
    return () => window.clearTimeout(t);
  }, [dir]);

  useEffect(() => {
    const unsubs: Array<() => void> = [];
    let disposed = false;
    const track = (u: () => void) => { if (disposed) u(); else unsubs.push(u); };
    void onMaintEvent<UninstallProgress>('maint-uninstall-progress', (p) => setUProg(p)).then(track);
    void onMaintEvent<UninstallCompletedEvent>('maint-uninstall-completed', (ev) => {
      setUReport(ev.report);
      setNeedsHelperExit(ev.needsHelperExit);
      setRunning(false);
      setPage(2);
    }).then(track);
    void onMaintEvent<MaintErrorEvent>('maint-uninstall-failed', (ev) => {
      setUError(formatCoreError(ev.error));
      setRunning(false);
      setPage(0);
    }).then(track);
    return () => { disposed = true; unsubs.forEach((u) => u()); };
  }, []);

  const selFlags = {
    removeShortcuts, removeFfmpeg, removeSettings, removeRecords, removeExports, removeCache, removeLogs,
  };
  const protectedSelected = needsDeleteConfirmation(selFlags);

  const selectedCount = 1 + (removeShortcuts ? 1 : 0) + (removeFfmpeg ? 1 : 0) + (removeSettings ? 1 : 0) + (removeRecords ? 1 : 0) + (removeExports ? 1 : 0) + (removeCache ? 1 : 0) + (removeLogs ? 1 : 0);
  const protectedCount = [removeFfmpeg, removeSettings, removeRecords, removeExports, removeCache, removeLogs].filter(Boolean).length;
  const selectedBytes = (overview?.protectedDataSizes || []).reduce((acc, c) => {
    if (c.id === 'program') return acc + c.bytes;
    const key: Record<string, boolean> = {
      shortcuts: removeShortcuts, ffmpeg: removeFfmpeg, settings: removeSettings, records: removeRecords, exports: removeExports, cache: removeCache, logs: removeLogs,
    };
    return key[c.id] ? acc + c.bytes : acc;
  }, 0);

  const categoryMeta = (id: string): { checked: boolean; locked: boolean; badge: string; onChange?: (v: boolean) => void } => {
    switch (id) {
      case 'program': return { checked: true, locked: true, badge: '主程序必选' };
      case 'shortcuts': return { checked: removeShortcuts, locked: false, badge: removeShortcuts ? '将移除' : '保留', onChange: setRemoveShortcuts };
      case 'ffmpeg': return { checked: removeFfmpeg, locked: false, badge: removeFfmpeg ? '已勾选删除' : '默认保留', onChange: setRemoveFfmpeg };
      case 'settings': return { checked: removeSettings, locked: false, badge: removeSettings ? '已勾选删除' : '默认保留', onChange: setRemoveSettings };
      case 'records': return { checked: removeRecords, locked: false, badge: removeRecords ? '已勾选删除' : '默认保留', onChange: setRemoveRecords };
      case 'exports': return { checked: removeExports, locked: false, badge: removeExports ? '已勾选删除' : '默认保留', onChange: setRemoveExports };
      case 'cache': return { checked: removeCache, locked: false, badge: removeCache ? '已勾选删除' : '默认保留', onChange: setRemoveCache };
      case 'logs': return { checked: removeLogs, locked: false, badge: removeLogs ? '已勾选删除' : '默认保留', onChange: setRemoveLogs };
      default: return { checked: false, locked: false, badge: '' };
    }
  };

  const selectedCategories = (overview?.protectedDataSizes || []).filter((c) => categoryMeta(c.id).checked);
  const protectedLabels = [
    removeFfmpeg ? 'FFmpeg 运行环境' : null,
    removeSettings ? '用户配置与导入字体' : null,
    removeRecords ? '分析记录' : null,
    removeExports ? '导出的报告与 CSV' : null,
    removeCache ? '缓存文件' : null,
    removeLogs ? '日志文件' : null,
  ].filter(Boolean) as string[];

  const openConfirm = () => {
    setConfirmText('');
    setModalError(null);
    setUError(null);
    setConfirmOpen(true);
  };

  const runUninstall = async () => {
    setModalError(null);
    if (protectedSelected && confirmText.trim() !== 'DELETE') {
      setModalError('请输入大写 DELETE 后再确认删除受保护数据。');
      return;
    }
    setStarting(true);
    try {
      await maintInvoke<boolean>('start_uninstall', {
        installDir: dir.trim(),
        selection: { ...selFlags, confirmText },
        allowSystemIntegration: allowSys,
      });
      // Server-side validation passed (synchronous). Switch to stage view and wait for events.
      setConfirmOpen(false);
      setUProg(null);
      setUReport(null);
      setUError(null);
      setRunning(true);
      setPage(1);
    } catch (e) {
      // Backend validation rejected before deleting a single byte — stay on modal with error intact.
      setModalError(formatCoreError(e));
    } finally {
      setStarting(false);
    }
  };

  const exitUninstaller = useCallback(async () => {
    try {
      await maintInvoke<void>('exit_maintenance', {
        installDir: needsHelperExit ? (uReport && overview ? overview.installDir : dir.trim()) : null,
        launchLeftoverHelper: needsHelperExit,
      });
    } catch {
      window.close();
    }
  }, [needsHelperExit, uReport, overview, dir]);

  const currentStageIdx = uProg ? STAGE_ORDER.findIndex((s) => s.stage === uProg.stage) : -1;
  const canUninstall = Boolean(overview?.isManagedInstall) && Boolean(dir.trim()) && !running;

  return (
    <>
      <aside className="inst-sidebar">
        <div className="inst-brand">
          <div className="inst-brand-name">Video Analyzer</div>
          <div className="inst-brand-ver va-mono">卸载程序 · x64</div>
        </div>
        <div className="inst-steps">
          {STEPS.map((label, idx) => {
            const done = idx < page;
            const active = idx === page;
            return (
              <div key={label} className={`inst-step${active ? ' is-active' : ''}${done ? ' is-done' : ''}`}>
                <div className="inst-step-left">
                  <span className="inst-step-num">{done ? <Icon name="check" size={12} /> : `0${idx + 1}`}</span>
                  <span>{label}</span>
                </div>
              </div>
            );
          })}
        </div>
        <div className="inst-sidebar-foot">
          默认不删除个人数据<br />FFmpeg 与配置均默认保留<br />DELETE 由后端独立复核
        </div>
      </aside>

      <div className="inst-body-col">
        <div className="inst-content va-scroll" data-testid="inst-body">
          {page === 0 && (
            <>
              <h1 className="inst-page-title">卸载 Video Analyzer</h1>
              <p className="inst-page-desc">主程序默认移除；FFmpeg、配置、分析记录、缓存与日志默认全部保留。勾选个人数据后需要输入 DELETE 再次确认。</p>

              <div className="va-field">
                <label className="va-field__label">目标安装目录（含 .video-analyzer-install 标记才允许卸载）</label>
                <div className="path-row">
                  <input className="va-input va-mono" value={dir} data-testid="uninstall-dir-input" onChange={(e) => setDir(e.target.value)} />
                </div>
              </div>

              {overview && !overview.isManagedInstall && (
                <div className="inline-error" data-testid="uninstall-not-managed">该目录没有 Video Analyzer 受管安装标记，卸载已被安全策略锁定（绝不会清空任意文件夹）。</div>
              )}
              {overviewErr && <div className="inline-error">{overviewErr}</div>}
              {uError && <div className="inline-error" data-testid="uninstall-error-banner">{uError}</div>}

              <div className="uninstall-summary" data-testid="uninstall-summary">
                已选 {selectedCount} 项（约 {(selectedBytes / 1048576).toFixed(1)} MB）·{' '}
                {protectedCount
                  ? <span style={{ color: 'var(--va-inst-uninstall-warning-color)' }}>包含 {protectedCount} 类受保护数据，将要求输入 DELETE</span>
                  : <span>个人数据与 FFmpeg 保持保留</span>}
              </div>

              <div>
                {(overview?.protectedDataSizes || []).map((cat) => {
                  const meta = categoryMeta(cat.id);
                  const sizeLabel = cat.id === 'shortcuts' ? (allowSys ? '按授权清理' : '未授权系统集成') : formatBytes(cat.bytes);
                  return (
                    <div className="u-item" key={cat.id} data-testid={`u-item-${cat.id}`}>
                      <input
                        className="u-item-check"
                        type="checkbox"
                        id={`u-check-${cat.id}`}
                        data-testid={`u-check-${cat.id}`}
                        checked={meta.checked}
                        disabled={meta.locked || running}
                        onChange={(e) => meta.onChange?.(e.target.checked)}
                        aria-label={cat.label}
                      />
                      <div>
                        <div className="u-title-row">
                          <span>{cat.label}</span>
                          <span className={`va-badge ${cat.isProtected && meta.checked ? 'va-badge--caution' : ''}`}>{meta.badge}</span>
                        </div>
                        {cat.paths.length > 0 ? (
                          <div className="u-path">
                            {cat.paths.slice(0, 2).map((p) => <div key={p}><PathText text={p} /></div>)}
                            {cat.paths.length > 2 && <div className="va-subtle">… 等共 {cat.paths.length} 个受管文件（仅删除安装清单内文件）</div>}
                          </div>
                        ) : (
                          <div className="u-path">仅作用于指向本安装目录的快捷方式（需勾选下方系统集成授权）</div>
                        )}
                      </div>
                      <div className="u-size">{sizeLabel}</div>
                    </div>
                  );
                })}
              </div>

              <div className="opt-item" style={{ marginTop: 'var(--va-space-3)' }}>
                <label className="va-check">
                  <input type="checkbox" checked={allowSys} onChange={(e) => setAllowSys(e.target.checked)} data-testid="u-allow-sys" />
                  <span>授权清理 HKCU 卸载登记与指向本目录的桌面/开始菜单快捷方式</span>
                </label>
                <span className="opt-sub">默认不勾选：不触碰注册表与真实快捷方式。卸载程序只会删除上列明确路径，绝不动用户其他文件。</span>
              </div>
            </>
          )}

          {page === 1 && (
            <>
              <h1 className="inst-page-title">{uProg?.label || '正在卸载 Video Analyzer'}</h1>
              <p className="inst-page-desc">{uProg?.message || '正在按勾选项执行分阶段卸载；未勾选的目录不会被触碰。'}</p>
              <div className="progress-band" style={{ paddingTop: 4 }}>
                <ProgressBar percent={uProg?.percent ?? 2} />
              </div>
              <div className="stage-list">
                {STAGE_ORDER.map((s, idx) => {
                  const cls = currentStageIdx < 0 ? '' : idx < currentStageIdx ? 'is-done' : idx === currentStageIdx ? 'is-active' : '';
                  const stateText = currentStageIdx < 0 ? '等待' : idx < currentStageIdx ? '已完成' : idx === currentStageIdx ? '进行中…' : '等待';
                  return (
                    <div className={`stage-row ${cls}`} key={s.stage}>
                      <span>{s.name}</span>
                      <span className="va-mono" style={{ fontSize: 11 }}>{stateText}</span>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {page === 2 && (
            <>
              <h1 className="inst-page-title">卸载完成</h1>
              <p className="inst-page-desc">卸载流程已结束。下方列出实际移除与保留的路径和项目，方便核对。</p>
              <div className="done-hero">
                <div className="done-icon"><Icon name="check" size={22} /></div>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 600 }}>{uReport?.errors?.length ? '主程序已卸载（部分项目需注意）' : '卸载处理已完成'}</div>
                  <div className="va-subtle" style={{ fontSize: 12, marginTop: 4 }}>你保留的个人数据仍在原位置，重新安装后可继续使用。</div>
                </div>
              </div>
              <div className="done-summary-item">
                <div className="done-summary-k">已移除内容</div>
                <div className="done-summary-v" data-testid="uninstall-removed-list">{uReport?.removed?.length ? uReport.removed.join('、') : '无（或见注意事项）'}</div>
              </div>
              <div className="done-summary-item">
                <div className="done-summary-k">已保留内容</div>
                <div className="done-summary-v" data-testid="uninstall-preserved-list">{uReport?.preserved?.length ? uReport.preserved.join('、') : '未检测到仍需保留的已列目录（或未勾选删除项为空）'}</div>
              </div>
              <div className="done-summary-item">
                <div className="done-summary-k">安装根目录剩余项</div>
                <div className="done-summary-v va-mono" style={{ fontSize: 12 }} data-testid="uninstall-remaining-items">
                  {uReport?.installDirRemainingItems?.length ? uReport.installDirRemainingItems.join('、') : '安装目录已清空或已移除（若有助手收尾则在退出后完成）'}
                </div>
              </div>
              {uReport?.notes?.length ? (
                <div className="done-summary-item">
                  <div className="done-summary-k">执行说明</div>
                  {uReport.notes.map((n, i) => <div key={i} className="va-subtle" style={{ fontSize: 12, marginTop: 3 }}>{n}</div>)}
                </div>
              ) : null}
              {uReport?.errors?.length ? (
                <div className="inline-error">
                  {uReport.errors.map((e, i) => <div key={i}>{e}</div>)}
                </div>
              ) : null}
              {needsHelperExit && <p className="source-note">点击「退出」后，窗口将关闭，并由同目录临时清理助手移除维护程序自身 exe 并在目录为空时移除安装文件夹。不会弹出任何命令行窗口。</p>}
            </>
          )}
        </div>

        <div className="inst-footer" data-testid="inst-footer">
          {page === 0 && (
            <>
              <div className="inst-footer-left"><span className="va-subtle" style={{ fontSize: 11 }}>卸载仅作用于明确列出的受管路径，绝不动用户其他文件</span></div>
              <div className="inst-footer-right">
                <button className="va-btn" type="button" disabled={running} onClick={() => void maintInvoke<void>('exit_maintenance', { installDir: null, launchLeftoverHelper: false })}>取消卸载</button>
                <button className="va-btn va-btn-primary" type="button" data-testid="btn-uninstall-next" disabled={!canUninstall} onClick={openConfirm}>卸载选中项</button>
              </div>
            </>
          )}
          {page === 1 && (
            <>
              <div className="inst-footer-left"><span className="va-subtle" style={{ fontSize: 11 }}>正在执行真实文件操作，请稍候…</span></div>
              <div className="inst-footer-right"><button className="va-btn" type="button" disabled>请稍候…</button></div>
            </>
          )}
          {page === 2 && (
            <>
              <div className="inst-footer-left"><span className="va-subtle" style={{ fontSize: 11 }}>卸载流程已结束</span></div>
              <div className="inst-footer-right">
                <button className="va-btn va-btn-primary" type="button" data-testid="btn-uninstall-exit" onClick={() => void exitUninstaller()}>退出</button>
              </div>
            </>
          )}
        </div>
      </div>

      <Modal
        open={confirmOpen}
        title={protectedSelected ? '二次确认：删除个人数据或运行环境' : '确认移除程序文件'}
        onClose={() => { if (!starting) setConfirmOpen(false); }}
        locked={starting}
        initialFocusSelector=".u-cancel-safe-btn"
        badge={protectedSelected ? <span className="va-badge va-badge--alert">需输入 DELETE</span> : undefined}
        footer={
          <>
            <button className="va-btn u-cancel-safe-btn" type="button" data-autofocus disabled={starting} onClick={() => setConfirmOpen(false)}>取消</button>
            <button
              className={`va-btn ${protectedSelected ? 'va-btn-danger' : 'va-btn-primary'}`}
              type="button"
              data-testid="btn-confirm-delete"
              disabled={starting || (protectedSelected && confirmText.trim() !== 'DELETE')}
              onClick={() => void runUninstall()}
            >
              {starting ? '正在启动卸载…' : protectedSelected ? '确认永久删除并卸载' : '确认卸载'}
            </button>
          </>
        }
      >
        <p className="modal-note">
          {protectedSelected
            ? `你勾选了 ${protectedLabels.join('、')}。这些项目属于个人数据或独立运行环境，删除后无法恢复。`
            : '将移除以下程序文件与所选项目；未勾选的个人数据与 FFmpeg 保持保留。'}
        </p>
        <div className="confirm-path-list">
          {selectedCategories.map((c) => (
            <div className="confirm-path-row" key={c.id}>
              <code>
                {c.paths.length > 0
                  ? (c.paths.length <= 3 ? c.paths.join('\n') : `${c.paths.slice(0, 3).join('\n')}\n… 共 ${c.paths.length} 项`)
                  : `${c.label}（需启用系统集成授权）`}
              </code>
              <span className="va-mono" style={{ whiteSpace: 'nowrap' }}>{formatBytes(c.bytes)}</span>
            </div>
          ))}
        </div>
        {protectedSelected && (
          <div className="va-field" style={{ marginTop: 10 }}>
            <label className="va-field__label" htmlFor="confirm-delete-input">请输入大写 DELETE 以确认删除上列受保护数据</label>
            <input
              id="confirm-delete-input"
              data-testid="confirm-delete-input"
              className="va-input va-mono"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              aria-invalid={confirmText.length > 0 && confirmText.trim() !== 'DELETE'}
              placeholder="DELETE"
              autoComplete="off"
            />
          </div>
        )}
        {modalError && <div className="inline-error" data-testid="uninstall-modal-error">{modalError}</div>}
      </Modal>
    </>
  );
}
