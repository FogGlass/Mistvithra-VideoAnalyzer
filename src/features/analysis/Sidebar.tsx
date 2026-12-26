import React from 'react';
import { Icon } from '../../components/ui/Icon';
import { toast } from '../../components/ui/toastBus';
import { vaBridge } from '../../api/bridge';
import { useTheme } from '../../theme/ThemeContext';
import type { AnalysisController } from './useAnalysisSession';

export function Sidebar({ ctrl, activeNav, onNav, onOpenFiles, onOpenFont, onOpenFfmpeg, collapsed }: {
  ctrl: AnalysisController;
  activeNav: 'bitrate' | 'frames';
  onNav: (nav: 'bitrate' | 'frames') => void;
  onOpenFiles: () => void;
  onOpenFont: () => void;
  onOpenFfmpeg: () => void;
  collapsed: boolean;
}) {
  const { settings, refreshSettings } = useTheme();

  if (collapsed) {
    return (
      <aside className="sidebar sidebar--collapsed">
        <button className={`side-icon-btn${activeNav === 'bitrate' ? ' is-active' : ''}`} title="码率曲线" onClick={() => onNav('bitrate')}><Icon name="chart" size={17} /></button>
        <button className={`side-icon-btn${activeNav === 'frames' ? ' is-active' : ''}`} title="帧与 GOP 分析" onClick={() => onNav('frames')}><Icon name="film" size={17} /></button>
        <button className="side-icon-btn" title="字体替换 (Ctrl+,)" onClick={onOpenFont}><Icon name="type" size={17} /></button>
        <div className="side-bottom-icons">
          <button className="side-icon-btn" title="导入视频" onClick={onOpenFiles}><Icon name="folder-open" size={17} /></button>
          <button className="side-icon-btn" title="FFmpeg 环境" onClick={onOpenFfmpeg}><span className={`va-dot ${ctrl.ffStatus.installed ? 'va-dot--ok' : 'va-dot--caution'}`} /></button>
        </div>
      </aside>
    );
  }

  return (
    <aside className="sidebar" aria-label="主导航">
      <div className="side-scroll va-scroll">
        <div className="side-section-label">分析视图</div>
        <button className={`side-nav-item${activeNav === 'bitrate' ? ' is-active' : ''}`} type="button" onClick={() => onNav('bitrate')}>
          <Icon name="chart" size={15} /><span>码率曲线</span>
        </button>
        <button className={`side-nav-item${activeNav === 'frames' ? ' is-active' : ''}`} type="button" onClick={() => {
          onNav('frames');
          if (ctrl.summary && ctrl.frameStatus === 'idle') void ctrl.startFrameScanAction(ctrl.selectedVideoIndex);
        }}>
          <Icon name="film" size={15} /><span>帧与 GOP 分析</span>
        </button>

        <div className="side-section-label">外观与工具</div>
        <button className="side-nav-item" type="button" onClick={onOpenFont} data-testid="sidebar-font-entry">
          <Icon name="type" size={15} /><span>字体替换</span><span className="side-kbd">Ctrl+,</span>
        </button>
        <button className="side-nav-item" type="button" onClick={onOpenFfmpeg}>
          <Icon name="package" size={15} /><span>FFmpeg 环境</span>
        </button>

        {ctrl.cachedSessions.length > 0 && (
          <>
            <div className="side-section-label"><span>本次分析会话</span><span className="va-badge">{ctrl.cachedSessions.length}</span></div>
            <div className="recent-list">
              {ctrl.cachedSessions.map((entry) => (
                <button
                  key={entry.jobId}
                  type="button"
                  className={`recent-item${ctrl.sessionJobId === entry.jobId ? ' is-active' : ''}`}
                  onClick={() => void ctrl.switchCachedSession(entry.jobId)}
                  title={entry.summary.metadata.filePath}
                >
                  <span className="recent-name">{entry.summary.metadata.fileName}</span>
                  <span className="recent-meta">{entry.summary.basis.toUpperCase()} · {entry.summary.metadata.videoStreams[0]?.codecName || '—'}</span>
                </button>
              ))}
            </div>
          </>
        )}

        <div className="side-section-label">
          <span>最近打开</span>
          {settings.recentFiles.length > 0 && (
            <button className="side-mini-btn" type="button" onClick={() => void (async () => {
              await vaBridge.clearRecentFiles();
              await refreshSettings();
              toast('已清空最近打开列表（不影响磁盘上的视频文件）');
            })()}>清空</button>
          )}
        </div>
        <div className="recent-list">
          {settings.recentFiles.map((p) => {
            const name = p.split(/[\\/]/).pop() || p;
            return (
              <button key={p} type="button" className={`recent-item${ctrl.summary?.metadata.filePath === p ? ' is-active' : ''}`} onClick={() => ctrl.openFiles([p])} title={p}>
                <span className="recent-name">{name}</span>
                <span className="recent-meta">点击重新读取并分析</span>
              </button>
            );
          })}
          {settings.recentFiles.length === 0 && <div className="side-empty">暂无记录（完成分析后自动记录）</div>}
        </div>
      </div>

      <button className="side-dropzone" type="button" onClick={onOpenFiles}>
        <Icon name="folder-open" size={15} /><span>拖入视频，或点击导入</span>
      </button>

      <button className="side-ffmpeg" type="button" onClick={onOpenFfmpeg} data-testid="sidebar-ffmpeg-status">
        <div className="sf-top">
          <span className={`va-dot ${ctrl.ffStatus.installed ? 'va-dot--ok' : 'va-dot--caution'}`} />
          <span>FFmpeg 环境</span>
          <span className={`va-badge ${ctrl.ffStatus.installed ? 'va-badge--ok' : 'va-badge--caution'}`}>{ctrl.ffStatus.installed ? '就绪' : '未安装'}</span>
        </div>
        <div className="sf-sub">{ctrl.ffStatus.version ? `Release Full · ${ctrl.ffStatus.version}` : '点击下载独立 Release Full Static'}</div>
      </button>
    </aside>
  );
}
