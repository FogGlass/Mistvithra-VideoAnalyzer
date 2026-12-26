import React, { useCallback, useEffect, useState } from 'react';
import { Icon } from '../components/ui/Icon';
import { formatCoreError } from '../types/media';
import type { FfmpegProgress } from '../types/media';
import { maintInvoke, onMaintEvent } from './maintBridge';
import type {
  FfmpegProgress as MaintFfProg, InstallFinishedEvent, InstallProgress, InstallReport,
  MaintContext, MaintErrorEvent, MaintFfmpegFinishedEvent,
} from './types';
import { FfmpegBand, InstallSoftwareBand } from './components';
import { PayloadPickerView, usePayloadInspector } from './usePayloadInspector';

interface Props {
  ctx: MaintContext;
  mode: 'update' | 'repair';
  onSwitchMode: (m: 'update' | 'repair') => void;
  onBusyChange: (busy: boolean) => void;
  onRequestClose: () => void;
}

const UPDATE_STEPS = ['版本与说明', '校验与替换', '安装与重启'];
const REPAIR_STEPS = ['修复选项', '执行修复', '完成'];

export function UpdateFlow({ ctx, mode, onSwitchMode, onBusyChange, onRequestClose }: Props) {
  const isRepair = mode === 'repair';
  const steps = isRepair ? REPAIR_STEPS : UPDATE_STEPS;

  const [page, setPage] = useState(0);
  const [dir, setDir] = useState(ctx.installDir);
  const [allowSys, setAllowSys] = useState(false);
  const [withFfmpegRepair, setWithFfmpegRepair] = useState(false);
  const [allowUnsigned, setAllowUnsigned] = useState(false);
  const [directNoProxy, setDirectNoProxy] = useState(false);

  const p = usePayloadInspector(ctx.payloadPath || '', ctx.payloadSha256, ctx.publicKeyText);

  const [prog, setProg] = useState<InstallProgress | null>(null);
  const [done, setDone] = useState(false);
  const [report, setReport] = useState<InstallReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [launchAfter, setLaunchAfter] = useState(true);

  const [ffProg, setFfProg] = useState<FfmpegProgress | null>(null);
  const [ffFinished, setFfFinished] = useState<MaintFfmpegFinishedEvent | null>(null);
  const [ffRunning, setFfRunning] = useState(false);

  useEffect(() => { setPage(0); setError(null); setDone(false); setProg(null); setReport(null); }, [mode]);
  useEffect(() => { onBusyChange(running || ffRunning); }, [running, ffRunning, onBusyChange]);

  useEffect(() => {
    const unsubs: Array<() => void> = [];
    let disposed = false;
    const track = (u: () => void) => { if (disposed) u(); else unsubs.push(u); };
    void onMaintEvent<InstallProgress>('maint-install-progress', (pr) => setProg(pr)).then(track);
    void onMaintEvent<InstallFinishedEvent>('maint-install-finished', (ev) => {
      setProg((prev) => ({ stage: 'complete', percent: 100, message: '更新文件写入完成', filesDone: prev?.filesTotal ?? ev.report.filesInstalled, filesTotal: prev?.filesTotal ?? ev.report.filesInstalled }));
      setDone(true);
      setReport(ev.report);
      setRunning(false);
      if (ev.ffmpegPending) setFfRunning(true);
      else window.setTimeout(() => setPage(2), 220);
    }).then(track);
    void onMaintEvent<MaintErrorEvent>('maint-install-failed', (ev) => {
      setError(formatCoreError(ev.error));
      setRunning(false);
    }).then(track);
    void onMaintEvent<FfmpegProgress>('maint-ffmpeg-progress', (fp) => {
      setFfProg(fp);
      if (['completed', 'cancelled', 'failed'].includes(fp.stage)) setFfRunning(false);
    }).then(track);
    void onMaintEvent<MaintFfmpegFinishedEvent>('maint-ffmpeg-finished', (ev) => {
      setFfFinished(ev);
      setFfRunning(false);
    }).then(track);
    return () => { disposed = true; unsubs.forEach((u) => u()); };
  }, []);

  const canStart = Boolean(dir.trim()) && Boolean(p.inspection?.manifestVersion) && p.effectiveSha256.length === 64 && !p.sidecarConflict;

  // True ONLY after backend progress proves outer ZIP SHA256 + minisign verification already succeeded
  // (verify_and_extract_payload runs both gates before emitting prepare progress).
  const signatureAndZipHashPassed = Boolean(prog && ['prepare', 'install_main', 'shortcuts', 'complete'].includes(prog.stage)) || done;

  const startExecution = async (ffmpegAfter: boolean) => {
    if (!canStart) return;
    setPage(1);
    setProg(null);
    setDone(false);
    setReport(null);
    setError(null);
    setFfProg(null);
    setFfFinished(null);
    setRunning(true);
    setFfRunning(ffmpegAfter);
    try {
      await maintInvoke<boolean>('start_install_payload', {
        payloadZip: p.payloadZip.trim(),
        expectedSha256: p.effectiveSha256,
        signatureText: p.signatureText.trim() || null,
        publicKeyText: p.publicKeyText.trim() || null,
        allowUnsignedForTest: ctx.allowUnsignedTest && allowUnsigned,
        installDir: dir.trim(),
        allowSystemIntegration: isRepair && allowSys,
        createDesktop: isRepair && allowSys,
        createStart: isRepair && allowSys,
        installFfmpeg: ffmpegAfter,
        cleanFfmpegRestart: false,
        directFfmpegNoProxy: directNoProxy,
      });
    } catch (e) {
      setError(formatCoreError(e));
      setRunning(false);
      setFfRunning(false);
    }
  };

  const startStandaloneFfmpeg = useCallback(async () => {
    setFfProg(null);
    setFfFinished(null);
    setFfRunning(true);
    try {
      await maintInvoke<boolean>('start_ffmpeg_only_for_install_dir', { installDir: dir.trim(), cleanRestart: false, directNoProxy });
    } catch (e) {
      setFfRunning(false);
      setFfFinished({ ok: false, status: ctx.ffmpegStatus, error: { code: 'FFMPEG_START', message: formatCoreError(e) } });
    }
  }, [dir, directNoProxy, ctx.ffmpegStatus]);

  const currentVer = ctx.installation?.version || '未登记';
  const targetVer = report?.version || p.inspection?.manifestVersion || '未知';

  const exitAndMaybeLaunch = async () => {
    try {
      if (launchAfter && report) await maintInvoke<boolean>('launch_installed_app', { installDir: report.installDir });
    } catch { /* still exit */ }
    await maintInvoke<void>('exit_maintenance', { installDir: null, launchLeftoverHelper: false });
  };

  return (
    <>
      <aside className="inst-sidebar">
        <div className="inst-brand">
          <div className="inst-brand-name">Video Analyzer</div>
          <div className="inst-brand-ver va-mono">{isRepair ? '修复程序' : '更新程序'} · x64</div>
        </div>
        <div className="inst-steps">
          {steps.map((label, idx) => {
            const doneStep = idx < page;
            const active = idx === page;
            return (
              <div key={label} className={`inst-step${active ? ' is-active' : ''}${doneStep ? ' is-done' : ''}`}>
                <div className="inst-step-left">
                  <span className="inst-step-num">{doneStep ? <Icon name="check" size={12} /> : `0${idx + 1}`}</span>
                  <span>{label}</span>
                </div>
              </div>
            );
          })}
        </div>
        <div className="inst-sidebar-foot">
          更新与 FFmpeg 环境解耦<br />签名与 SHA256 强制核验<br />用户配置与分析记录保留
        </div>
      </aside>

      <div className="inst-body-col">
        <div className="inst-content va-scroll" data-testid="inst-body">
          {page === 0 && !isRepair && (
            <>
              <h1 className="inst-page-title">{p.inspection?.manifestVersion ? '可用版本已载入，等待验证安装' : '更新 Video Analyzer'}</h1>
              <p className="inst-page-desc">当前版本与目标版本均从本地真实状态读取。更新包需同时通过外层 ZIP SHA256 与 minisign 签名验证，未通过前不会改动现有程序。</p>
              <div className="version-pair">
                <div className="ver-block"><span className="ver-label">当前版本</span>v{currentVer}</div>
                <div className="va-subtle" style={{ textAlign: 'center' }}>→</div>
                <div className="ver-block ver-block--target"><span className="ver-label">目标版本</span>{p.inspection?.manifestVersion ? `v${p.inspection.manifestVersion}` : '待选择'}</div>
              </div>

              <PayloadPickerView p={p} allowUnsignedTest={ctx.allowUnsignedTest} allowUnsigned={allowUnsigned} setAllowUnsigned={setAllowUnsigned} />

              <div className="release-notes va-scroll">
                <h3>程序文件保护与替换范围</h3>
                <ul>
                  <li>仅替换负载 manifest.json 中登记并通过逐文件 SHA256 复核的程序文件。</li>
                  <li>写入采用逐文件暂存 + 旧文件旁置：任一文件失败或用户取消即自动回滚全部已发布更改。</li>
                  <li>用户配置 <code>settings.json</code>、导入的字体库、分析导出记录与 FFmpeg 运行环境不在程序清单内，绝不参与覆盖或删除。</li>
                  <li>包未内嵌发行说明字段时不显示任何示意更新文案。</li>
                </ul>
              </div>

              <div className="disk-check">
                <div>
                  <span className="va-muted">FFmpeg 运行环境（独立维护）</span>
                  <div className="va-subtle" style={{ fontSize: 11, marginTop: 3 }}>
                    {ctx.ffmpegStatus.installed ? `当前已安装 ${ctx.ffmpegStatus.version || ''}（自检${ctx.ffmpegStatus.selfTestPassed ? '通过' : '未通过'}）` : '当前未安装'} · 不捆绑进主程序更新进度
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <label className="va-check" title="绕过环境代理直连">
                    <input type="checkbox" checked={directNoProxy} onChange={(e) => setDirectNoProxy(e.target.checked)} />
                    <span style={{ fontSize: 11 }}>直连</span>
                  </label>
                  <button className="va-btn va-btn-sm" type="button" disabled={ffRunning} onClick={() => void startStandaloneFfmpeg()}>
                    {ffRunning ? 'FFmpeg 任务进行中…' : '单独下载 / 更新 FFmpeg'}
                  </button>
                </div>
              </div>
              {(ffProg || ffFinished) && (
                <FfmpegBand enabled prog={ffProg} finished={ffFinished} running={ffRunning} onCancel={() => void maintInvoke<boolean>('cancel_ffmpeg_only')} onRetry={(c) => void startStandaloneFfmpeg()} />
              )}
            </>
          )}

          {page === 0 && isRepair && (
            <>
              <h1 className="inst-page-title">修复 Video Analyzer</h1>
              <p className="inst-page-desc">使用经过签名与哈希验证的原始负载重新写入受管程序文件。默认保留 FFmpeg、用户配置、字体库与分析记录。</p>
              <div className="va-field">
                <label className="va-field__label">安装目录</label>
                <div className="path-row">
                  <input className="va-input va-mono" value={dir} onChange={(e) => setDir(e.target.value)} data-testid="repair-dir-input" />
                </div>
              </div>
              <div className="ledger-row"><span className="lk">当前登记版本</span><span className="lv va-mono">v{currentVer}</span></div>
              <div className="ledger-row">
                <span className="lk">受管安装标记</span>
                <span className="lv">{ctx.installation?.isManagedInstall ? <span className="va-badge va-badge--ok">有效</span> : <span className="va-badge va-badge--caution">目录尚未受管（将按全新安装写入）</span>}</span>
              </div>
              <div className="opt-list" style={{ marginTop: 14 }}>
                <div className="opt-item"><label className="va-check"><input type="checkbox" checked disabled /><span>修复主程序文件与运行时资源（必选）</span></label></div>
                <div className="opt-item">
                  <label className="va-check"><input type="checkbox" checked={allowSys} onChange={(e) => setAllowSys(e.target.checked)} /><span>同时修复桌面与开始菜单快捷方式（写 HKCU）</span></label>
                  <span className="opt-sub">默认不勾选：不触碰注册表与快捷方式。勾选即表示你明确授权在当前用户配置单元创建指向上述安装目录的快捷方式。</span>
                </div>
                <div className="opt-item">
                  <label className="va-check"><input type="checkbox" checked={withFfmpegRepair} onChange={(e) => setWithFfmpegRepair(e.target.checked)} /><span>主程序修复后，独立下载 / 更新 FFmpeg 运行环境</span></label>
                  <span className="opt-sub">使用独立的 FFmpeg 进度带；用户配置 settings.json 与字体库始终不在修复删除范围内。</span>
                </div>
              </div>
              <PayloadPickerView p={p} allowUnsignedTest={ctx.allowUnsignedTest} allowUnsigned={allowUnsigned} setAllowUnsigned={setAllowUnsigned} />
              <label className="va-check" style={{ marginTop: 8 }}>
                <input type="checkbox" checked={directNoProxy} onChange={(e) => setDirectNoProxy(e.target.checked)} />
                <span>FFmpeg 下载绕过环境代理直连</span>
              </label>
            </>
          )}

          {page === 1 && (
            <>
              <h1 className="inst-page-title">{error ? (isRepair ? '修复未完成' : '更新未完成') : done ? (isRepair ? '修复写入完成' : '更新文件已写入') : (isRepair ? '正在修复 Video Analyzer' : '正在校验并替换程序文件')}</h1>
              <p className="inst-page-desc">当前程序只有在 ZIP SHA256、minisign 签名与暂存文件逐文件 SHA256 全部通过后才进入事务替换；失败即回滚。</p>
              <InstallSoftwareBand prog={prog} done={done} error={Boolean(error)} title={isRepair ? '主程序修复进度' : `主程序更新（v${currentVer} → v${targetVer}）`} />

              <div className="ledger-row">
                <span className="lk">外层 ZIP SHA256 与 minisign 签名</span>
                <span className="lv">{signatureAndZipHashPassed ? <span className="va-badge va-badge--ok">已通过</span> : error ? <span className="va-badge va-badge--alert">未通过</span> : <span className="va-badge va-badge--info">校验中</span>}</span>
              </div>
              <div className="ledger-row">
                <span className="lk">逐文件 SHA256 与事务状态</span>
                <span className="lv">{done ? <span className="va-badge va-badge--ok">全部写入并提交</span> : error ? <span className="va-badge va-badge--caution">已触发回滚保护</span> : prog?.filesTotal ? <span className="va-mono">{prog.filesDone} / {prog.filesTotal}</span> : '待开始'}</span>
              </div>
              <div className="ledger-row">
                <span className="lk">用户配置与分析记录</span>
                <span className="lv">不参与替换 · 原样保留</span>
              </div>

              {error && (
                <div className="inline-error" data-testid="update-error-banner">
                  {error}
                  <div style={{ marginTop: 4 }}>现有版本保护：失败或取消时已写入的新文件被回滚清理，原有文件恢复，settings.json 与全部分析记录未受影响。</div>
                </div>
              )}

              {(ffProg || ffRunning || ffFinished) && (
                <FfmpegBand enabled prog={ffProg} finished={ffFinished} running={ffRunning} onCancel={() => void maintInvoke<boolean>('cancel_ffmpeg_only')} onRetry={() => void startStandaloneFfmpeg()} />
              )}
            </>
          )}

          {page === 2 && (
            <>
              <h1 className="inst-page-title">{isRepair ? '修复完成' : '更新完成'}</h1>
              <p className="inst-page-desc">程序文件已写入目标目录，用户配置、字体设置与分析记录保持原样。</p>
              <div className="done-hero">
                <div className="done-icon"><Icon name="check" size={22} /></div>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 600 }}>Video Analyzer v{report?.version || targetVer} 已就绪</div>
                  <div className="va-subtle" style={{ fontSize: 12, marginTop: 4 }}>共写入 {report?.filesInstalled ?? 0} 个经逐文件 SHA256 校验的程序文件。</div>
                </div>
              </div>
              <div className="ledger-row"><span className="lk">安装位置</span><span className="lv va-mono">{report?.installDir || dir}</span></div>
              <div className="ledger-row"><span className="lk">版本变化</span><span className="lv va-mono">v{currentVer} → v{report?.version || targetVer}</span></div>
              <div className="ledger-row"><span className="lk">配置与字体库</span><span className="lv">完整保留（同一 settings.json 与 data/fonts/library）</span></div>
              <div className="ledger-row"><span className="lk">FFmpeg 环境</span><span className="lv">独立维护，未随主程序强制变更</span></div>
              <label className="va-check" style={{ marginTop: 16 }}>
                <input type="checkbox" checked={launchAfter} onChange={(e) => setLaunchAfter(e.target.checked)} />
                <span>完成后立即启动 Video Analyzer</span>
              </label>
            </>
          )}
        </div>

        <div className="inst-footer" data-testid="inst-footer">
          {page === 0 && (
            <>
              <div className="inst-footer-left">
                <button className="va-btn va-btn-sm va-btn-ghost" type="button" disabled={running || ffRunning} onClick={() => onSwitchMode(isRepair ? 'update' : 'repair')}>
                  {isRepair ? '返回更新页' : '切换到修复模式'}
                </button>
              </div>
              <div className="inst-footer-right">
                <button className="va-btn" type="button" onClick={onRequestClose}>稍后处理</button>
                <button className="va-btn va-btn-primary" type="button" data-testid="btn-start-update" disabled={!canStart || running} onClick={() => void startExecution(isRepair && withFfmpegRepair)}>
                  {isRepair ? '开始修复' : '验证并安装更新'}
                </button>
              </div>
            </>
          )}
          {page === 1 && (
            <>
              <div className="inst-footer-left">
                {running
                  ? <button className="va-btn va-btn-sm" type="button" onClick={() => void maintInvoke<boolean>('cancel_maintenance_job')}>取消（自动回滚）</button>
                  : error
                    ? <button className="va-btn va-btn-sm" type="button" onClick={() => setPage(0)}>返回重试</button>
                    : <span className="va-subtle" style={{ fontSize: 11 }}>事务已提交</span>}
              </div>
              <div className="inst-footer-right">
                {error && <button className="va-btn" type="button" onClick={onRequestClose}>关闭</button>}
                {error && <button className="va-btn va-btn-primary" type="button" onClick={() => void startExecution(isRepair && withFfmpegRepair)}>重试</button>}
                {!error && done && <button className="va-btn va-btn-primary" type="button" data-testid="btn-update-done" onClick={() => setPage(2)}>{isRepair ? '查看修复结果' : '完成更新'}</button>}
              </div>
            </>
          )}
          {page === 2 && (
            <>
              <div className="inst-footer-left"><span className="va-subtle" style={{ fontSize: 11 }}>更新与修复全程未触碰 settings.json</span></div>
              <div className="inst-footer-right">
                <button className="va-btn" type="button" onClick={() => void maintInvoke<void>('exit_maintenance', { installDir: null, launchLeftoverHelper: false })}>退出（稍后手动启动）</button>
                <button className="va-btn va-btn-primary" type="button" data-testid="btn-update-finish" onClick={() => void exitAndMaybeLaunch()}>{launchAfter ? '完成并启动' : '完成'}</button>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
