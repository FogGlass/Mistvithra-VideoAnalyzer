import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { MenuBar } from './components/ui/MenuBar';
import type { MenuDef } from './components/ui/MenuBar';
import { Icon } from './components/ui/Icon';
import { Modal } from './components/ui/Modal';
import { ToastViewport, toast } from './components/ui/toastBus';
import { vaBridge, isTauriRuntime } from './api/bridge';
import { useTheme } from './theme/ThemeContext';
import { useAnalysisSession } from './features/analysis/useAnalysisSession';
import { BitrateWorkspace } from './features/analysis/BitrateWorkspace';
import { InspectorPanel } from './features/analysis/InspectorPanel';
import type { InspectorTab } from './features/analysis/InspectorPanel';
import type { FontPreferences } from './types/media';
import { Sidebar } from './features/analysis/Sidebar';
import { FramePanel } from './features/frames/FramePanel';
import { FfmpegDialog } from './features/ffmpeg/FfmpegDialog';
import { FontSettingsDialog } from './features/fonts/FontSettingsDialog';
import { ExportDialog } from './features/export/ExportDialog';

export function App() {
  const { settings, resolvedTheme, setTheme, refreshSettings, setShowAreaFill, setYLogScale } = useTheme();
  const [ffmpegOpen, setFfmpegOpen] = useState(false);
  const openFfmpegModal = useCallback(() => setFfmpegOpen(true), []);
  const ctrl = useAnalysisSession(settings, { onFfmpegMissing: openFfmpegModal });

  const [activeNav, setActiveNav] = useState<'bitrate' | 'frames'>('bitrate');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('detail');
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [inspectorCollapsed, setInspectorCollapsed] = useState(() => window.innerWidth < 1320);
  const [fontOpen, setFontOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [dropOverlay, setDropOverlay] = useState(false);
  const [pathsInfo, setPathsInfo] = useState<{ dataDir: string } | null>(null);
  const [maintPromptMode, setMaintPromptMode] = useState<'install' | 'uninstall' | null>(null);
  const [maintLaunching, setMaintLaunching] = useState(false);

  const launchMaintenance = useCallback(async (mode: 'install' | 'uninstall') => {
    if (!isTauriRuntime) { toast('维护程序入口仅在 Windows 桌面程序内可用'); return; }
    setMaintLaunching(true);
    try {
      await vaBridge.openMaintenanceTool({ mode });
      setMaintPromptMode(null);
      // Release file locks so transactional replacement / uninstall preflight never hits a busy exe.
      await new Promise((r) => setTimeout(r, 450));
      await vaBridge.exitApplication();
    } catch (e) {
      toast(e && typeof e === 'object' && 'message' in e ? String((e as { message: string }).message) : String(e));
    } finally {
      setMaintLaunching(false);
    }
  }, []);

  const openVideoDialog = useCallback(async () => {
    try {
      const paths = await vaBridge.pickVideoFiles();
      if (paths.length) {
        if (paths.length > 1) toast(`已加入 ${paths.length} 个视频到串行分析队列`);
        ctrl.openFiles(paths);
      }
    } catch (e) {
      toast(e && typeof e === 'object' && 'message' in e ? String((e as { message: string }).message) : String(e));
    }
  }, [ctrl.openFiles]);

  // Native Tauri drag-drop of OS paths.
  useEffect(() => {
    let unsub: (() => void) | undefined;
    let disposed = false;
    void vaBridge.onDragDropPaths((paths) => {
      setDropOverlay(false);
      if (paths.length) {
        if (paths.length > 1) toast(`检测到 ${paths.length} 个文件，已加入串行队列`);
        ctrl.openFiles(paths);
      }
    }).then((u) => { if (disposed) u(); else unsub = u; });

    const onOver = () => setDropOverlay(true);
    const onLeave = () => setDropOverlay(false);
    window.addEventListener('va-native-drag-over', onOver);
    window.addEventListener('va-native-drag-leave', onLeave);

    const onSwitchNav = (e: Event) => {
      const nav = (e as CustomEvent<string>).detail;
      if (nav === 'bitrate' || nav === 'frames') setActiveNav(nav);
    };
    window.addEventListener('va-switch-nav', onSwitchNav);

    void vaBridge.getPathsInfo().then((p) => setPathsInfo({ dataDir: p.dataDir })).catch(() => {});

    return () => {
      disposed = true;
      if (unsub) unsub();
      window.removeEventListener('va-native-drag-over', onOver);
      window.removeEventListener('va-native-drag-leave', onLeave);
      window.removeEventListener('va-switch-nav', onSwitchNav);
    };
  }, [ctrl.openFiles]);

  // Browser fallback HTML5 drag events for overlay (analysis rejected honestly on drop).
  useEffect(() => {
    if (isTauriRuntime) return;
    const onOver = (e: DragEvent) => { e.preventDefault(); setDropOverlay(true); };
    const onLeave = () => setDropOverlay(false);
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      setDropOverlay(false);
      toast('浏览器预览模式无法运行 FFprobe；请启动构建出的 VideoAnalyzer.exe 进行真实分析');
    };
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  const resetZoom = useCallback(() => ctrl.chartRef.current?.resetZoom(), [ctrl.chartRef]);
  const toggleTheme = useCallback(() => { void setTheme(resolvedTheme === 'dark' ? 'light' : 'dark'); }, [resolvedTheme, setTheme]);

  // Global keyboard shortcuts (never steal Space from focused buttons).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const inField = !!el && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA');
      const onButton = !!el && !!el.closest('button');

      if (e.code === 'Space' && !inField && !onButton && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        ctrl.chartRef.current?.setSpaceCursor(true);
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); void openVideoDialog(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key === ',') { e.preventDefault(); setFontOpen(true); return; }
      if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r')) { e.preventDefault(); ctrl.reloadCurrent(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e') { e.preventDefault(); setExportOpen(true); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'i') { e.preventDefault(); setInspectorCollapsed((v) => !v); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); setLeftCollapsed((v) => !v); return; }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'd') { e.preventDefault(); toggleTheme(); return; }
      if (e.key === 'Escape') {
        // Modals close themselves in capture phase; if we see Escape here no modal handled it.
        if (ctrl.selection) ctrl.setSelection(null);
        return;
      }
      if (inField || e.ctrlKey || e.altKey || e.metaKey) return;
      const k = e.key.toLowerCase();
      if (k === 'v') ctrl.toggleSeries('video');
      else if (k === 'a') ctrl.toggleSeries('audio');
      else if (k === 't') ctrl.toggleSeries('total');
      else if (k === 'r') resetZoom();
      else if (k === 'p') void ctrl.jumpPeak('max');
      else if (e.key === ']') void ctrl.jumpPeak('next');
      else if (e.key === '[') void ctrl.jumpPeak('prev');
      else if (e.key === '+' || e.key === '=') ctrl.chartRef.current?.zoomBy(0.65);
      else if (e.key === '-') ctrl.chartRef.current?.zoomBy(1 / 0.65);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') ctrl.chartRef.current?.setSpaceCursor(false);
    };
    const onBlur = () => ctrl.chartRef.current?.setSpaceCursor(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [ctrl, openVideoDialog, resetZoom, toggleTheme]);

  // Expose controller handle for deterministic automated E2E tests of real UI & backend.
  useEffect(() => {
    (window as unknown as Record<string, unknown>).__VA_TEST__ = {
      ctrl,
      openFiles: (paths: string[]) => ctrl.openFiles(paths),
      cancel: () => ctrl.cancelCurrent(),
      openFontSettings: () => setFontOpen(true),
      openFfmpeg: () => setFfmpegOpen(true),
      openExport: () => setExportOpen(true),
      setTheme: (t: string) => setTheme(t),
      refreshSettings,
      previewFonts: async (p: FontPreferences) => {
        // Directly persist via bridge and refresh ThemeContext so chart/DOM update.
        await vaBridge.saveFontPreferences(p);
        await refreshSettings();
      },
      importFontPath: (path: string) => vaBridge.importFontFromPath(path),
      importFontViaUi: async () => {
        setFontOpen(true);
      },
    };
  }, [ctrl, setTheme, refreshSettings]);

  const menus: MenuDef[] = useMemo(() => [
    {
      label: '文件',
      items: [
        { label: '打开视频…', shortcut: 'Ctrl+O', action: () => void openVideoDialog() },
        { label: '重新加载', shortcut: 'F5', action: () => ctrl.reloadCurrent(), disabled: !ctrl.summary },
        { sep: true },
        { label: '导出码率 / 报告…', shortcut: 'Ctrl+E', action: () => setExportOpen(true), disabled: !ctrl.summary },
        { sep: true },
        { label: '退出', shortcut: 'Alt+F4', action: () => window.close() },
      ],
    },
    {
      label: '视图',
      items: [
        { label: resolvedTheme === 'dark' ? '切换到浅色主题' : '切换到深色主题', shortcut: 'Ctrl+Shift+D', action: toggleTheme },
        { label: '跟随 Windows 系统主题', checked: settings.theme === 'system', action: () => void setTheme('system') },
        { sep: true },
        { label: '折叠左侧导航', shortcut: 'Ctrl+B', checked: leftCollapsed, action: () => setLeftCollapsed((v) => !v) },
        { label: '折叠右侧详情栏', shortcut: 'Ctrl+I', checked: inspectorCollapsed, action: () => setInspectorCollapsed((v) => !v) },
        { sep: true },
        { label: '淡色面积填充（平底无渐变）', checked: settings.showAreaFill, action: () => void setShowAreaFill(!settings.showAreaFill) },
        { label: '对数纵轴（大动态 VBR）', checked: settings.yLogScale, action: () => void setYLogScale(!settings.yLogScale) },
        { label: '复位时间轴缩放', shortcut: 'R', action: resetZoom },
      ],
    },
    {
      label: '分析',
      items: [
        { label: '跳到最高峰值', shortcut: 'P', disabled: !ctrl.summary, action: () => void ctrl.jumpPeak('max') },
        { label: '上一显著峰值', shortcut: '[', disabled: !ctrl.summary, action: () => void ctrl.jumpPeak('prev') },
        { label: '下一显著峰值', shortcut: ']', disabled: !ctrl.summary, action: () => void ctrl.jumpPeak('next') },
        { sep: true },
        { label: '运行帧级扫描（I/P/B 与 GOP）', disabled: !ctrl.summary, action: () => { setActiveNav('frames'); void ctrl.startFrameScanAction(ctrl.selectedVideoIndex); } },
        { label: '取消当前任务', disabled: ctrl.jobStatus !== 'running', action: ctrl.cancelCurrent },
      ],
    },
    {
      label: '工具',
      items: [
        { label: '字体替换（界面 / 中文 / 等宽）…', shortcut: 'Ctrl+,', action: () => setFontOpen(true) },
        { label: 'FFmpeg 独立环境管理…', action: () => setFfmpegOpen(true) },
        { sep: true },
        { label: '卸载 Video Analyzer…', action: () => setMaintPromptMode('uninstall') },
      ],
    },
    {
      label: '帮助',
      items: [
        { label: '键盘与鼠标快捷键', action: () => setShortcutsOpen(true) },
        { label: '关于与第三方许可证', action: () => setAboutOpen(true) },
      ],
    },
  ], [ctrl, resolvedTheme, settings.theme, settings.showAreaFill, settings.yLogScale, leftCollapsed, inspectorCollapsed, openVideoDialog, toggleTheme, setTheme, setShowAreaFill, setYLogScale, resetZoom]);

  const statusLabel = ctrl.jobStatus === 'running'
    ? ctrl.progress?.message || '正在分析…'
    : ctrl.jobStatus === 'error' ? '分析失败（查看提示）'
    : ctrl.jobStatus === 'cancelled' ? '已取消上次分析'
    : ctrl.summary ? `已载入真实数据：${ctrl.summary.totalPackets.toLocaleString()} 个包` : '就绪（尚未载入视频）';

  return (
    <div className="app-shell">
      <MenuBar menus={menus} right={
        <>
          {!isTauriRuntime && <span className="va-badge va-badge--caution" title="当前未在 Tauri 桌面容器内运行">浏览器预览 · 无后端</span>}
          <span className="theme-indicator">{settings.theme === 'system' ? '跟随系统' : resolvedTheme === 'dark' ? '深色' : '浅色'}</span>
          <button className="va-btn va-btn-ghost va-btn-sm" type="button" onClick={toggleTheme} title="切换深色 / 浅色主题">
            <Icon name={resolvedTheme === 'dark' ? 'moon' : 'sun'} size={14} />
          </button>
        </>
      } />

      <div className="toolbar" role="toolbar" aria-label="分析工具栏">
        <button className="va-btn va-btn-primary" type="button" onClick={() => void openVideoDialog()} title="打开视频 (Ctrl+O)">
          <Icon name="folder-open" size={15} /><span>打开视频</span>
        </button>
        <button className="va-btn va-btn-ghost va-icon-btn" type="button" onClick={ctrl.reloadCurrent} title="重新加载 (F5)" aria-label="重新加载" disabled={!ctrl.summary || ctrl.jobStatus === 'running'}>
          <Icon name="refresh" size={16} />
        </button>
        <div className="tb-sep" />

        <div className="va-segmented" aria-label="时间基准">
          <button type="button" className="va-segmented__item" aria-pressed={ctrl.basis === 'pts'} onClick={() => { if (ctrl.basis !== 'pts') ctrl.changeBasis('pts'); }} title="按 pts_time 展示播放时间轴">PTS</button>
          <button type="button" className="va-segmented__item" aria-pressed={ctrl.basis === 'dts'} onClick={() => { if (ctrl.basis !== 'dts') ctrl.changeBasis('dts'); }} title="按 dts_time 观察解码顺序（会重新扫描数据包）">DTS</button>
        </div>

        <span className="tb-label hide-compact">桶宽</span>
        <select className="va-input tb-select va-num" aria-label="采样桶宽" value={ctrl.bucketSec} onChange={(e) => ctrl.setBucketSec(Number(e.target.value))}>
          <option value="0.1">0.1 s</option>
          <option value="0.5">0.5 s</option>
          <option value="1">1 s</option>
          <option value="2">2 s</option>
          <option value="5">5 s</option>
          {![0.1, 0.5, 1, 2, 5].includes(ctrl.bucketSec) && <option value={ctrl.bucketSec}>{ctrl.bucketSec} s</option>}
        </select>

        <div className="tb-sep" />
        <button type="button" className="series-toggle" data-series="video" aria-pressed={ctrl.visible.video} onClick={() => ctrl.toggleSeries('video')} title="视频码率显隐 (V)"><span className="line-swatch line-swatch--video" />视频</button>
        <button type="button" className="series-toggle" data-series="audio" aria-pressed={ctrl.visible.audio} onClick={() => ctrl.toggleSeries('audio')} title="音频码率显隐 (A)"><span className="line-swatch line-swatch--audio" />音频</button>
        <button type="button" className="series-toggle" data-series="total" aria-pressed={ctrl.visible.total} onClick={() => ctrl.toggleSeries('total')} title="合计码率显隐 (T)"><span className="line-swatch line-swatch--total" />合计</button>
        <div className="tb-sep" />

        <button className="va-btn va-btn-ghost va-icon-btn" type="button" onClick={() => ctrl.chartRef.current?.zoomBy(0.6)} title="放大" aria-label="放大"><Icon name="zoom-in" size={16} /></button>
        <button className="va-btn va-btn-ghost va-icon-btn" type="button" onClick={() => ctrl.chartRef.current?.zoomBy(1 / 0.6)} title="缩小" aria-label="缩小"><Icon name="zoom-out" size={16} /></button>
        <button className="va-btn va-btn-sm" type="button" onClick={resetZoom} title="全图 (R)">全图</button>

        <div className="tb-spacer" />

        <select className="va-input tb-select stream-select hide-compact" aria-label="视频流选择" title="选择分析的视频流" value={ctrl.selectedVideoIndex ?? ''} onChange={(e) => ctrl.selectStreamVideo(Number(e.target.value))}>
          {(ctrl.summary?.metadata.videoStreams || []).map((v, i) => <option key={v.index} value={v.index}>V:{i} (idx {v.index}) {v.codecName || ''}</option>)}
          {!ctrl.summary && <option value="">视频流 —</option>}
        </select>
        <select className="va-input tb-select stream-select hide-compact" aria-label="音频流选择" title="选择分离统计的音频流" value={ctrl.selectedAudioIndex ?? ''} onChange={(e) => ctrl.selectStreamAudio(Number(e.target.value))}>
          {(ctrl.summary?.metadata.audioStreams || []).map((a, i) => <option key={a.index} value={a.index}>A:{i} (idx {a.index}) {a.language ? `${a.language}` : (a.codecName || '')}</option>)}
          {!ctrl.summary && <option value="">音频流 —</option>}
        </select>
        <select className="va-input tb-select tb-select-stat hide-compact" aria-label="统计口径" value={ctrl.statMetric} onChange={(e) => ctrl.setStatMetric(e.target.value as 'video' | 'total')}>
          <option value="video">视频包口径</option>
          <option value="total">视音频合计口径</option>
        </select>

        <button className="va-btn va-btn-sm font-toolbar-btn" type="button" onClick={() => setFontOpen(true)} title="字体替换 (Ctrl+,)" data-testid="toolbar-font-btn">
          <Icon name="type" size={14} /><span>字体</span>
        </button>
        <button className="va-btn va-btn-sm" type="button" onClick={() => setExportOpen(true)} title="导出 CSV / 报告 (Ctrl+E)" disabled={!ctrl.summary}>导出</button>
      </div>

      <div className="workspace">
        <Sidebar
          ctrl={ctrl}
          activeNav={activeNav}
          onNav={setActiveNav}
          onOpenFiles={() => void openVideoDialog()}
          onOpenFont={() => setFontOpen(true)}
          onOpenFfmpeg={() => setFfmpegOpen(true)}
          collapsed={leftCollapsed}
        />

        <main className="center-stage">
          {activeNav === 'bitrate' ? (
            <BitrateWorkspace ctrl={ctrl} onOpenFiles={() => void openVideoDialog()} onOpenExport={() => setExportOpen(true)} />
          ) : (
            <FramePanel ctrl={ctrl} />
          )}
        </main>

        {!inspectorCollapsed && <InspectorPanel ctrl={ctrl} tab={inspectorTab} setTab={setInspectorTab} />}
        {inspectorCollapsed && (
          <button className="inspector-restore-handle" type="button" title="展开右侧详情栏 (Ctrl+I)" onClick={() => setInspectorCollapsed(false)}>
            <Icon name="panel-right" size={16} />
          </button>
        )}
      </div>

      <footer className="statusbar">
        <div className="status-left">
          <span className={`va-dot ${ctrl.jobStatus === 'running' ? 'va-dot--info' : ctrl.jobStatus === 'error' ? 'va-dot--alert' : ctrl.ffStatus.installed ? 'va-dot--ok' : 'va-dot--caution'}`} />
          <span className="status-text-truncate">{statusLabel}</span>
          {ctrl.pendingQueue.length > 0 && <span className="va-badge">队列还有 {ctrl.pendingQueue.length} 个</span>}
          {ctrl.jobStatus === 'running' && <button className="va-btn va-btn-sm va-btn-danger-outline" type="button" onClick={ctrl.cancelCurrent}>取消</button>}
        </div>
        <div className="status-center va-mono" title={pathsInfo ? `数据目录：${pathsInfo.dataDir}` : undefined}>
          {ctrl.probeBucket ? `探针 ${formatProbeTime(ctrl.probeBucket.start)} · V ${ctrl.probeBucket.videoMbps.toFixed(2)} Mbps` : '滚轮缩放 · 左键框选 · 中键/Space+左键平移 · Ctrl+, 字体替换'}
        </div>
        <button className="status-ffmpeg-btn" type="button" onClick={() => setFfmpegOpen(true)} data-testid="status-ffmpeg-btn">
          <span className={`va-dot ${ctrl.ffStatus.installed ? 'va-dot--ok' : 'va-dot--caution'}`} />
          <span>{ctrl.ffStatus.installed ? `FFmpeg ${ctrl.ffStatus.version || ''} 已验证` : 'FFmpeg 未就绪（点击安装）'}</span>
        </button>
      </footer>

      <FontSettingsDialog open={fontOpen} onClose={() => { setFontOpen(false); void refreshSettings(); }} />
      <FfmpegDialog open={ffmpegOpen} onClose={() => { setFfmpegOpen(false); void ctrl.refreshFfmpegStatus(); }} onStatusChange={ctrl.refreshFfmpegStatus} />
      <ExportDialog
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        summary={ctrl.summary}
        sessionJobId={ctrl.sessionJobId}
        selection={ctrl.selection}
        viewRange={ctrl.viewRange}
        bucketSec={ctrl.bucketSec}
        videoStreamIndex={ctrl.selectedVideoIndex}
        audioStreamIndex={ctrl.selectedAudioIndex}
      />

      <Modal open={shortcutsOpen} title="键盘与鼠标操作" onClose={() => setShortcutsOpen(false)}>
        <table className="va-table">
          <tbody>
            {[
              ['Ctrl+O', '打开视频（多选进入串行队列）'],
              ['Ctrl+,', '打开字体替换设置'],
              ['V / A / T', '切换视频 / 音频泳道 / 合计曲线显隐'],
              ['滚轮 / Shift+滚轮', '以光标为中心缩放时间轴 / 平移'],
              ['左键拖动', '框选时间区间并调用后端计算区间统计'],
              ['中键 / Space+左键', '平移时间轴'],
              ['P / [ / ]', '跳到最大峰值 / 上一峰值 / 下一峰值'],
              ['R / 双击曲线 / 全图', '复位全片时间轴'],
              ['Ctrl+E', '导出 CSV 或 JSON 报告'],
              ['Esc', '清除选区或关闭弹窗'],
            ].map(([k, desc]) => <tr key={k}><td style={{ width: 190 }}><span className="va-kbd">{k}</span></td><td>{desc}</td></tr>)}
          </tbody>
        </table>
      </Modal>

      <Modal open={aboutOpen} title="关于 Video Analyzer 与第三方声明" onClose={() => setAboutOpen(false)}>
        <div className="ledger-row"><span className="lk">产品</span><span className="lv">Video Analyzer 0.1.0 · Windows 11 x64</span></div>
        <div className="ledger-row"><span className="lk">视觉体系</span><span className="lv">基于 Stringers flight-deck 的 Windows overrides · Design Tokens</span></div>
        <div className="ledger-row"><span className="lk">图表引擎</span><span className="lv">Apache ECharts 6.1.0（Apache-2.0）</span></div>
        <div className="ledger-row"><span className="lk">桌面与核心</span><span className="lv">Tauri 2 · Rust · React · TypeScript</span></div>
        <div className="ledger-row"><span className="lk">媒体引擎</span><span className="lv">独立管理的 FFmpeg / FFprobe Release Full Static（GPLv3，单独进程调用）</span></div>
        <p className="modal-note">FFmpeg 不静态链接进主程序，而是作为独立未修改命令行程序由软件下载、SHA256 校验并调用。其许可证、版权与对应源码获取信息随 FFmpeg 安装记录在数据目录 version.json 及 licenses/ 目录中；主程序、安装/维护器共用同一套 Design Tokens。</p>
      </Modal>

      <Modal
        open={maintPromptMode !== null}
        title="打开卸载程序"
        onClose={() => { if (!maintLaunching) setMaintPromptMode(null); }}
        footer={
          <>
            <button className="va-btn" type="button" disabled={maintLaunching} onClick={() => setMaintPromptMode(null)}>取消</button>
            <button className="va-btn va-btn-primary" type="button" disabled={maintLaunching} onClick={() => maintPromptMode && void launchMaintenance(maintPromptMode)}>
              {maintLaunching ? '正在启动…' : '启动维护程序并退出主程序'}
            </button>
          </>
        }
      >
        <p className="modal-note">维护程序（安装 / 更新 / 修复 / 卸载）与主程序使用同一套 Design Tokens、主题与字体替换设置。</p>
        <div className="ledger-row"><span className="lk">运行方式</span><span className="lv">启动独立 VideoAnalyzer-Maintenance.exe 后自动退出当前主程序窗口</span></div>
        <div className="ledger-row"><span className="lk">为什么退出主程序</span><span className="lv">避免替换或删除正在被占用的 exe 文件；维护程序会验证签名与 SHA256</span></div>
        <div className="ledger-row"><span className="lk">用户数据</span><span className="lv">settings.json、字体库、分析记录与 FFmpeg 默认全部保留（卸载时另有明确勾选与 DELETE 门槛）</span></div>
      </Modal>

      {dropOverlay && (
        <div className="drop-overlay" onMouseLeave={() => setDropOverlay(false)}>
          <div className="drop-overlay-box">
            <h2 style={{ margin: '0 0 8px', fontSize: 20 }}>松开以导入视频文件</h2>
            <p className="va-muted" style={{ margin: 0 }}>MP4 · MKV · MOV · WebM · AVI · TS · M4V（多文件自动串行排队）</p>
          </div>
        </div>
      )}

      <ToastViewport />
    </div>
  );
}

function formatProbeTime(t: number): string {
  const m = Math.floor(t / 60);
  const s = (t - m * 60).toFixed(3).padStart(6, '0');
  return `${String(m).padStart(2, '0')}:${s}s`;
}
