import React, { useCallback, useEffect, useState } from 'react';
import { Icon } from '../components/ui/Icon';
import { formatCoreError } from '../types/media';
import type { FfmpegProgress, FfmpegStatus } from '../types/media';
import { maintInvoke, onMaintEvent, pickInstallDirectory } from './maintBridge';
import type {
  DiskInfo, FfmpegProgress as MaintFfProg, InstallFinishedEvent, InstallProgress, InstallReport,
  MaintContext, MaintErrorEvent, MaintFfmpegFinishedEvent,
} from './types';
import { FfmpegBand, InstallSoftwareBand, formatBytes } from './components';
import { PayloadPickerView, usePayloadInspector } from './usePayloadInspector';

const STEPS = ['目录与选项', '安装与 FFmpeg', '完成安装'];

interface Props {
  ctx: MaintContext;
  onBusyChange: (busy: boolean) => void;
  onOpenLicenses: () => void;
  onRequestClose: () => void;
}

export function InstallFlow({ ctx, onBusyChange, onOpenLicenses, onRequestClose }: Props) {
  const [step, setStep] = useState(0);
  const [dir, setDir] = useState(ctx.installDir);
  const [disk, setDisk] = useState<DiskInfo | null>(null);
  const [allowSys, setAllowSys] = useState(false);
  const [desktopShortcut, setDesktopShortcut] = useState(true);
  const [startShortcut, setStartShortcut] = useState(true);
  const [withFfmpeg, setWithFfmpeg] = useState(true);
  const [directNoProxy, setDirectNoProxy] = useState(false);
  const [allowUnsigned, setAllowUnsigned] = useState(false);

  const p = usePayloadInspector(ctx.payloadPath || '', ctx.payloadSha256, ctx.publicKeyText);
  const [useEmbedded, setUseEmbedded] = useState<boolean>(ctx.embeddedAvailable && !ctx.payloadPath);

  const [installProg, setInstallProg] = useState<InstallProgress | null>(null);
  const [installDone, setInstallDone] = useState(false);
  const [installReport, setInstallReport] = useState<InstallReport | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);

  const [ffProg, setFfProg] = useState<MaintFfProg | null>(null);
  const [ffFinished, setFfFinished] = useState<MaintFfmpegFinishedEvent | null>(null);
  const [ffRunning, setFfRunning] = useState(false);
  const [ffStatus, setFfStatus] = useState<FfmpegStatus>(ctx.ffmpegStatus);

  const [launchAfter, setLaunchAfter] = useState(true);

  useEffect(() => { onBusyChange(installing || ffRunning); }, [installing, ffRunning, onBusyChange]);

  // Real required disk space: uncompressed payload bytes × 2 transaction headroom + real FFmpeg static footprint (~800MiB reserve).
  const payloadBytes = useEmbedded ? (ctx.embeddedUncompressedBytes || 0) : (p.inspection?.uncompressedBytes || 0);
  const requiredBytes = payloadBytes > 0 ? payloadBytes * 2 + (withFfmpeg ? 800 * 1048576 : 0) : 0;

  useEffect(() => {
    const d = dir.trim();
    if (!d) { setDisk(null); return; }
    const t = window.setTimeout(() => {
      maintInvoke<DiskInfo>('check_disk_space', { installDir: d, requiredBytes }).then(setDisk).catch(() => setDisk(null));
    }, 220);
    return () => window.clearTimeout(t);
  }, [dir, requiredBytes]);

  // Event subscriptions run once on mount; functional state updates avoid stale closures.
  useEffect(() => {
    const unsubs: Array<() => void> = [];
    let disposed = false;
    const track = (u: () => void) => { if (disposed) u(); else unsubs.push(u); };
    void onMaintEvent<InstallProgress>('maint-install-progress', (prog) => {
      setInstallProg(prog);
    }).then(track);
    void onMaintEvent<InstallFinishedEvent>('maint-install-finished', (ev) => {
      setInstallProg((prev) => ({ stage: 'complete', percent: 100, message: '主程序文件写入完成', filesDone: prev?.filesTotal ?? ev.report.filesInstalled, filesTotal: prev?.filesTotal ?? ev.report.filesInstalled }));
      setInstallDone(true);
      setInstallReport(ev.report);
      setInstalling(false);
      if (!ev.ffmpegPending) {
        maintInvoke<FfmpegStatus>('get_ffmpeg_status_for_dir', { installDir: ev.report.installDir }).then(setFfStatus).catch(() => {});
        window.setTimeout(() => setStep(2), 250);
      }
    }).then(track);
    void onMaintEvent<MaintErrorEvent>('maint-install-failed', (ev) => {
      setInstallError(formatCoreError(ev.error));
      setInstalling(false);
      setFfRunning(false);
    }).then(track);
    void onMaintEvent<FfmpegProgress>('maint-ffmpeg-progress', (prog) => {
      setFfProg(prog);
      if (prog.stage === 'completed') setFfRunning(false);
      if (prog.stage === 'cancelled' || prog.stage === 'failed') setFfRunning(false);
    }).then(track);
    void onMaintEvent<MaintFfmpegFinishedEvent>('maint-ffmpeg-finished', (ev) => {
      setFfFinished(ev);
      setFfRunning(false);
      setFfStatus(ev.status);
    }).then(track);
    return () => { disposed = true; unsubs.forEach((u) => u()); };
  }, []);

  const canStart = useEmbedded
    ? (ctx.embeddedAvailable && Boolean(dir.trim()) && Boolean(disk?.enough ?? true))
    : (Boolean(dir.trim()) && Boolean(p.payloadZip.trim()) && Boolean(p.inspection?.manifestVersion)
      && p.effectiveSha256.length === 64 && !p.sidecarConflict && Boolean(disk?.enough ?? true));

  const startInstall = async () => {
    if (!canStart) return;
    setStep(1);
    setInstallProg(null);
    setInstallDone(false);
    setInstallReport(null);
    setInstallError(null);
    setFfProg(null);
    setFfFinished(null);
    setInstalling(true);
    setFfRunning(withFfmpeg);
    try {
      if (useEmbedded) {
        await maintInvoke<boolean>('start_embedded_install', {
          installDir: dir.trim(),
          allowSystemIntegration: allowSys,
          createDesktop: allowSys && desktopShortcut,
          createStart: allowSys && startShortcut,
          installFfmpeg: withFfmpeg,
          directFfmpegNoProxy: directNoProxy,
        });
        return;
      }
      await maintInvoke<boolean>('start_install_payload', {
        payloadZip: p.payloadZip.trim(),
        expectedSha256: p.effectiveSha256,
        signatureText: p.signatureText.trim() || null,
        publicKeyText: p.publicKeyText.trim() || null,
        allowUnsignedForTest: ctx.allowUnsignedTest && allowUnsigned,
        installDir: dir.trim(),
        allowSystemIntegration: allowSys,
        createDesktop: allowSys && desktopShortcut,
        createStart: allowSys && startShortcut,
        installFfmpeg: withFfmpeg,
        cleanFfmpegRestart: false,
        directFfmpegNoProxy: directNoProxy,
      });
    } catch (e) {
      setInstallError(formatCoreError(e));
      setInstalling(false);
      setFfRunning(false);
    }
  };

  const startFfmpegOnly = useCallback(async (cleanRestart: boolean) => {
    setWithFfmpeg(true);
    setFfProg(null);
    setFfFinished(null);
    setFfRunning(true);
    try {
      await maintInvoke<boolean>('start_ffmpeg_only_for_install_dir', {
        installDir: (installReport?.installDir || dir).trim(), cleanRestart, directNoProxy,
      });
    } catch (e) {
      setFfRunning(false);
      setFfFinished({ ok: false, status: ffStatus, error: { code: 'FFMPEG_START', message: formatCoreError(e) } });
    }
  }, [installReport?.installDir, dir, directNoProxy, ffStatus]);

  const retryInstall = async () => {
    setStep(0);
  };

  const exitAndMaybeLaunch = async () => {
    try {
      if (launchAfter && installReport) {
        await maintInvoke<boolean>('launch_installed_app', { installDir: installReport.installDir });
      }
    } catch { /* still exit cleanly */ }
    await maintInvoke<void>('exit_maintenance', { installDir: null, launchLeftoverHelper: false });
  };

  const title = step === 2 ? 'Video Analyzer 安装完成' : step === 1 ? '正在安装 Video Analyzer' : '安装 Video Analyzer';
  const stepIdx = step;

  return (
    <>
      <aside className="inst-sidebar">
        <div className="inst-brand"><div className="inst-brand-name">Video Analyzer</div><div className="inst-brand-ver va-mono">v{installReport?.version || ctx.installation?.version || ctx.appVersion} · x64</div></div>
        <div className="inst-steps">
          {STEPS.map((label, idx) => {
            const done = idx < stepIdx;
            const active = idx === stepIdx;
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
          Mistvithra<br />单文件内嵌签名安装包<br />仅写所选安装目录
        </div>
      </aside>
      <div className="inst-body-col">
        <div className="inst-content va-scroll" data-testid="inst-body">
          {step === 0 && (
            <>
              <h1 className="inst-page-title">安装 Video Analyzer</h1>
              <p className="inst-page-desc">Mistvithra · Windows 11 x64 · 视频码率、数据包与 GOP 分析工具。程序文件已内嵌在本安装程序内并经签名验证。</p>

              <div className="va-field">
                <label className="va-field__label" htmlFor="install-dir-input">安装目录</label>
                <div className="path-row">
                  <input className="va-input va-mono" id="install-dir-input" data-testid="install-dir-input" value={dir} onChange={(e) => setDir(e.target.value)} />
                  <button
                    className="va-btn"
                    type="button"
                    data-testid="btn-browse-dir"
                    onClick={() => { void pickInstallDirectory(dir).then((p) => { if (p) setDir(p); }); }}
                  >
                    浏览…
                  </button>
                </div>
              </div>

              <div className="disk-check">
                <div>
                  <span className="va-muted">目标磁盘可用空间：</span>
                  <span className="va-mono" data-testid="disk-available">{disk ? `${(disk.availableBytes / 1073741824).toFixed(2)} GB` : '读取中…'}</span>
                  {dir.trim() && <div className="va-subtle" style={{ fontSize: 11, marginTop: 3 }}>{dir.trim()}</div>}
                </div>
                {disk && <span className={`va-badge ${disk.enough ? 'va-badge--ok' : 'va-badge--alert'}`}>{disk.enough ? '空间充足' : '空间不足'}</span>}
              </div>

              {useEmbedded ? (
                <div className="maint-embedded-card" data-testid="embedded-payload-card">
                  <div className="ledger-row">
                    <span className="lk">内置安装版本</span>
                    <span className="lv va-mono">v{ctx.embeddedVersion || ctx.appVersion} <span className="va-badge va-badge--ok" style={{ marginLeft: 8 }}>内嵌签名包 · 无需外部文件</span></span>
                  </div>
                  <div className="ledger-row">
                    <span className="lk">包完整性校验</span>
                    <span className="lv">编译期固定公钥 minisign 验签 + SHA256（后端强制执行）</span>
                  </div>
                  {ctx.embeddedSha256 && (
                    <div className="ledger-row"><span className="lk">内嵌包 SHA256</span><span className="lv va-mono">{ctx.embeddedSha256.slice(0, 20)}…</span></div>
                  )}
                </div>
              ) : (
                <PayloadPickerView p={p} allowUnsignedTest={ctx.allowUnsignedTest} allowUnsigned={allowUnsigned} setAllowUnsigned={setAllowUnsigned} />
              )}
              {ctx.embeddedAvailable && (
                <div style={{ marginTop: 'var(--va-space-1)' }}>
                  <button className="va-btn va-btn-sm va-btn-ghost" type="button" onClick={() => setUseEmbedded(!useEmbedded)}>
                    {useEmbedded ? '高级：改用外部负载包…' : '返回使用内置安装包（推荐）'}
                  </button>
                </div>
              )}

              <div className="opt-list" style={{ marginTop: 'var(--va-space-3)' }}>
                <div className="opt-item">
                  <label className="va-check">
                    <input type="checkbox" checked={withFfmpeg} onChange={(e) => setWithFfmpeg(e.target.checked)} data-testid="opt-with-ffmpeg" />
                    <span>安装后下载独立 FFmpeg 运行环境（Release Full Static）</span>
                  </label>
                  <span className="opt-sub">使用完全独立的一条进度带显示下载、SHA256、解压与自检；不修改系统 PATH 或已有 FFmpeg。取消勾选也可装完后在软件内随时下载。</span>
                </div>
                <div className="opt-item">
                  <label className="va-check">
                    <input type="checkbox" checked={directNoProxy} disabled={!withFfmpeg} onChange={(e) => setDirectNoProxy(e.target.checked)} />
                    <span>FFmpeg 下载绕过环境代理直连</span>
                  </label>
                </div>
                <div className="opt-item">
                  <label className="va-check">
                    <input type="checkbox" data-testid="allow-sys-checkbox" checked={allowSys} onChange={(e) => setAllowSys(e.target.checked)} />
                    <span>创建快捷方式并在 Windows 应用列表登记卸载入口（HKCU 当前用户，无需管理员）</span>
                  </label>
                  <span className="opt-sub">默认不勾选（纯文件安装，不碰注册表）。勾选即表示你授权写入当前用户配置单元；卸载入口指向已安装的 VideoAnalyzer-Maintenance.exe。</span>
                  {allowSys && (
                    <div className="maint-sub-checks">
                      <label className="va-check">
                        <input type="checkbox" checked={desktopShortcut} onChange={(e) => setDesktopShortcut(e.target.checked)} />
                        <span>桌面快捷方式</span>
                      </label>
                      <label className="va-check">
                        <input type="checkbox" checked={startShortcut} onChange={(e) => setStartShortcut(e.target.checked)} />
                        <span>开始菜单快捷方式</span>
                      </label>
                    </div>
                  )}
                </div>
              </div>
              <p className="source-note">FFmpeg 来源约束：ffmpeg.org/download.html → gyan.dev/builds/（Release Full Static，非 Essentials / 非 Shared）。版本、下载地址与 SHA256 均在运行时从官方发布页核实，不写死在程序中。</p>
              {(installError && !installing) && <div className="inline-error" data-testid="install-error-banner">{installError}</div>}
            </>
          )}

          {step === 1 && (
            <>
              <h1 className="inst-page-title" data-testid="install-progress-title">
                {installError ? '软件安装未完成' : installDone ? (ffFinished && !ffFinished.ok ? '主程序已安装，FFmpeg 需重试' : installDone && (!withFfmpeg || (ffFinished && ffFinished.ok)) ? '安装已完成' : '软件已就绪，正在安装 FFmpeg') : '正在安装 Video Analyzer'}
              </h1>
              <p className="inst-page-desc">下方两条进度带物理分开：软件安装进度与 FFmpeg 下载/校验/解压进度不会混成一个数字。</p>
              <InstallSoftwareBand prog={installProg} done={installDone} error={Boolean(installError)} title="软件安装进度" />
              {installError && (
                <div className="inline-error">
                  {installError}
                  <div className="va-subtle" style={{ marginTop: 4 }}>若错误发生在文件写入阶段，事务机制已自动回滚已写入的临时文件；用户配置与字体库不在替换范围内。</div>
                </div>
              )}
              <FfmpegBand
                enabled={withFfmpeg}
                prog={ffProg}
                finished={ffFinished}
                running={ffRunning || (installing && withFfmpeg && !ffFinished)}
                onCancel={() => void maintInvoke<boolean>('cancel_ffmpeg_only')}
                onRetry={(clean) => void startFfmpegOnly(clean)}
                onSkipToDone={() => setStep(2)}
              />
            </>
          )}

          {step === 2 && (
            <>
              <h1 className="inst-page-title">安装完成</h1>
              <p className="inst-page-desc">Video Analyzer 已安装到指定目录。用户配置、导入字体与分析记录目录独立于程序文件，后续更新不会覆盖。</p>
              <div className="done-hero">
                <div className="done-icon"><Icon name="check" size={22} /></div>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 600 }}>Video Analyzer {installReport?.version || ctx.installation?.version || ''} 已就绪</div>
                  <div className="va-subtle" style={{ fontSize: 12, marginTop: 4 }}>已写入 {installReport?.filesInstalled ?? 0} 个经 SHA256 验证的程序文件。</div>
                </div>
              </div>
              <div className="ledger-row"><span className="lk">安装位置</span><span className="lv va-mono">{installReport?.installDir || dir}</span></div>
              <div className="ledger-row">
                <span className="lk">快捷方式</span>
                <span className="lv">{installReport?.registryRegistered ? `已登记 HKCU 卸载项 · 创建 ${installReport.shortcutsCreated} 个快捷方式` : '未写注册表与快捷方式（安全模式）'}</span>
              </div>
              <div className="ledger-row">
                <span className="lk">FFmpeg 环境</span>
                <span className="lv">{ffStatus.installed && ffStatus.verifiedOk ? `已就绪并自检通过（${ffStatus.version || ''}）` : '未安装 / 未完成（可在应用内「工具 → FFmpeg 独立环境管理」随时下载）'}</span>
              </div>
              {installReport?.notes?.map((n, i) => <p key={i} className="source-note">{n}</p>)}
              {ffFinished && !ffFinished.ok && <div className="inline-warning">FFmpeg 未完成安装，主程序不受影响；进入主程序后可在 FFmpeg 管理面板重试下载。</div>}
              <label className="va-check" style={{ marginTop: 18 }}>
                <input type="checkbox" checked={launchAfter} onChange={(e) => setLaunchAfter(e.target.checked)} />
                <span>完成后启动 Video Analyzer</span>
              </label>
            </>
          )}
        </div>

        <div className="inst-footer" data-testid="inst-footer">
          {step === 0 && (
            <>
              <div className="inst-footer-left"><span className="va-subtle" style={{ fontSize: 11 }}>
                {payloadBytes > 0 ? `程序解压后 ${formatBytes(payloadBytes)} · 建议可用 ${formatBytes(requiredBytes)}` : '选择负载包后计算真实所需空间'}
                {withFfmpeg ? '（含 FFmpeg 实测约 706 MB 解压空间）' : ''}
              </span></div>
              <div className="inst-footer-right">
                <button className="va-btn" type="button" onClick={onRequestClose}>取消</button>
                <button className="va-btn va-btn-primary" type="button" data-testid="btn-start-install" disabled={!canStart} onClick={() => void startInstall()}>开始安装</button>
              </div>
            </>
          )}
          {step === 1 && (
            <>
              <div className="inst-footer-left">
                {installing
                  ? <button className="va-btn va-btn-sm" type="button" onClick={() => void maintInvoke<boolean>('cancel_maintenance_job')}>取消软件安装</button>
                  : installError
                    ? <button className="va-btn va-btn-sm" type="button" onClick={() => void retryInstall()}>返回重新配置</button>
                    : <span className="va-subtle" style={{ fontSize: 11 }}>程序文件已完成事务写入</span>}
              </div>
              <div className="inst-footer-right">
                {(installDone || installError) && (
                  <button className="va-btn va-btn-primary" type="button" data-testid="btn-goto-done" onClick={() => setStep(2)}>
                    {installError ? '查看结果' : '完成安装'}
                  </button>
                )}
              </div>
            </>
          )}
          {step === 2 && (
            <>
              <div className="inst-footer-left"><span className="va-subtle" style={{ fontSize: 11 }}>界面与主程序共享同一套 Design Tokens</span></div>
              <div className="inst-footer-right">
                <button className="va-btn" type="button" onClick={onOpenLicenses}>查看许可证说明</button>
                <button className="va-btn va-btn-primary" type="button" data-testid="btn-finish-exit" onClick={() => void exitAndMaybeLaunch()}>完成</button>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
