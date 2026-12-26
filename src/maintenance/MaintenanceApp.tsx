import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Icon } from '../components/ui/Icon';
import { Modal } from '../components/ui/Modal';
import { ToastViewport, toast } from '../components/ui/toastBus';
import { FontSettingsDialog } from '../features/fonts/FontSettingsDialog';
import { useTheme } from '../theme/ThemeContext';
import { formatCoreError } from '../types/media';
import { maintInvoke } from './maintBridge';
import type { MaintContext, MaintMode } from './types';
import { InstallFlow } from './InstallFlow';
import { UpdateFlow } from './UpdateFlow';
import { UninstallFlow } from './UninstallFlow';

const MODE_TITLES: Record<MaintMode, string> = {
  install: 'Video Analyzer 安装程序',
  update: 'Video Analyzer 更新程序',
  repair: 'Video Analyzer 修复程序',
  uninstall: 'Video Analyzer 卸载程序',
};

// Self-update intentionally omitted per product decision; backend --mode update/repair remains CLI-only.
const MODE_LABELS: Array<{ key: MaintMode; label: string }> = [
  { key: 'install', label: '安装' },
  { key: 'uninstall', label: '卸载' },
];

export function MaintenanceApp() {
  const { resolvedTheme, themeSetting, setTheme } = useTheme();
  const [ctx, setCtx] = useState<MaintContext | null>(null);
  const [mode, setMode] = useState<MaintMode>('install');
  const [busy, setBusy] = useState(false);
  const [fontOpen, setFontOpen] = useState(false);
  const [licenseOpen, setLicenseOpen] = useState(false);
  const [licenseDocs, setLicenseDocs] = useState<Array<[string, string]>>([]);
  const [docIdx, setDocIdx] = useState(0);
  const [loadErr, setLoadErr] = useState<string | null>(null);

  useEffect(() => {
    maintInvoke<MaintContext>('get_maintenance_context')
      .then((c) => {
        setCtx(c);
        setMode(c.mode);
      })
      .catch((e) => setLoadErr(formatCoreError(e)));
  }, []);

  useEffect(() => {
    document.title = MODE_TITLES[mode];
  }, [mode]);

  useEffect(() => {
    (window as unknown as Record<string, unknown>).__VA_MAINT_TEST__ = {
      getContext: () => ctx,
      getMode: () => mode,
      getBusy: () => busy,
      switchMode: (m: MaintMode) => { if (!busy) setMode(m); },
      maintInvoke,
    };
  }, [ctx, mode, busy]);

  const onBusyChange = useCallback((b: boolean) => setBusy(b), []);

  const cycleTheme = () => {
    const next = themeSetting === 'dark' ? 'light' : themeSetting === 'light' ? 'system' : 'dark';
    void setTheme(next);
  };

  const openLicenses = useCallback(() => {
    if (!ctx) return;
    maintInvoke<Array<[string, string]>>('get_ffmpeg_license_docs_for', { installDir: ctx.installDir })
      .then((docs) => { setLicenseDocs(docs); setDocIdx(0); setLicenseOpen(true); })
      .catch((e) => toast(formatCoreError(e)));
  }, [ctx]);

  const requestClose = useCallback(() => {
    void maintInvoke<void>('exit_maintenance', { installDir: null, launchLeftoverHelper: false });
  }, []);

  const topRight = useMemo(() => (
    <>
      <div className="va-segmented maint-mode-switch" aria-label="维护模式切换">
        {MODE_LABELS.map((m) => (
          <button
            key={m.key}
            type="button"
            className="va-segmented__item"
            aria-pressed={mode === m.key}
            disabled={busy}
            data-testid={`mode-btn-${m.key}`}
            onClick={() => { if (!busy) setMode(m.key); }}
          >
            {m.label}
          </button>
        ))}
      </div>
      <button className="va-btn va-btn-ghost va-btn-sm" type="button" onClick={cycleTheme} title="切换深色 / 浅色 / 跟随系统主题" data-testid="maint-theme-btn">
        <Icon name={resolvedTheme === 'dark' ? 'moon' : 'sun'} size={14} />
        <span>{themeSetting === 'system' ? '跟随系统' : resolvedTheme === 'dark' ? '深色' : '浅色'}</span>
      </button>
      <button className="va-btn va-btn-ghost va-btn-sm" type="button" onClick={() => setFontOpen(true)} title="替换界面、中文与等宽字体" data-testid="maint-font-btn">
        <Icon name="type" size={14} />
        <span>字体</span>
      </button>
      <button className="va-btn va-btn-ghost va-btn-sm va-icon-btn" type="button" onClick={requestClose} title="退出维护程序" aria-label="退出维护程序">
        <Icon name="x" size={15} />
      </button>
    </>
  ), [mode, busy, resolvedTheme, themeSetting, requestClose]);

  if (loadErr) {
    return <div className="inst-page maint-fallback-center"><div className="inline-error">维护程序初始化失败：{loadErr}</div></div>;
  }

  return (
    <div className="inst-page">
      <div className="inst-window" id="maint-window">
        <div className="maint-topbar">
          <div className="maint-topbar-left">
            <Icon name="package" size={14} />
            <span className="maint-title-text" data-testid="maint-window-title">{MODE_TITLES[mode]}</span>
            <span className="inst-titlebar-tag">Mistvithra · 与主程序共享 Design Tokens</span>
          </div>
          <div className="maint-topbar-right">{topRight}</div>
        </div>
        <div className="inst-main">
          {ctx && mode === 'install' && (
            <InstallFlow ctx={ctx} onBusyChange={onBusyChange} onOpenLicenses={openLicenses} onRequestClose={requestClose} />
          )}
          {ctx && (mode === 'update' || mode === 'repair') && (
            <UpdateFlow ctx={ctx} mode={mode} onSwitchMode={(m) => setMode(m)} onBusyChange={onBusyChange} onRequestClose={requestClose} />
          )}
          {ctx && mode === 'uninstall' && (
            <UninstallFlow ctx={ctx} onBusyChange={onBusyChange} />
          )}
        </div>
      </div>

      <FontSettingsDialog open={fontOpen} onClose={() => setFontOpen(false)} />

      <Modal
        open={licenseOpen}
        title="许可证与第三方声明"
        onClose={() => setLicenseOpen(false)}
        large
        footer={<><button className="va-btn va-btn-primary" type="button" onClick={() => setLicenseOpen(false)}>关闭</button></>}
      >
        <p className="modal-note">
          Video Analyzer 主程序与维护程序源码按 MIT 许可证发布。独立下载的 FFmpeg Release Full Static 构建以 GPLv3 分发（未修改、未静态链接进主程序，作为独立命令行进程调用）；归档内的许可证与第三方组件说明会完整保存在 data/ffmpeg/licenses，官方对应源码 commit 记录于 data/ffmpeg/version.json。
        </p>
        {licenseDocs.length === 0 ? (
          <p className="va-subtle">当前目录尚无已解压的 FFmpeg 许可证文本；安装 FFmpeg 后将自动归档 GPL 许可证与构建说明文件。</p>
        ) : (
          <>
            <div className="va-segmented" style={{ marginBottom: 8, flexWrap: 'wrap', height: 'auto' }}>
              {licenseDocs.map(([name], i) => (
                <button key={name} type="button" className="va-segmented__item" aria-pressed={docIdx === i} onClick={() => setDocIdx(i)}>{name}</button>
              ))}
            </div>
            <pre className="csv-preview va-mono va-scroll" style={{ height: 210 }}>{licenseDocs[docIdx]?.[1] || ''}</pre>
          </>
        )}
      </Modal>

      <ToastViewport />
    </div>
  );
}
