import React from 'react';
import type { MediaMetadata, SessionSummary, StreamInfo } from '../../types/media';
import { formatBytes, formatClock, formatMbps } from './chartMath';

function orNa(v: string | number | null | undefined, suffix = ''): string {
  if (v === null || v === undefined || v === '') return '未标注';
  return `${v}${suffix}`;
}

export function rateText(fps?: string | null): string {
  if (!fps || fps === '0/0') return '未标注';
  const [a, b] = fps.split('/').map(Number);
  if (b && Number.isFinite(a)) return `${(a / b).toFixed(3)} fps (${fps})`;
  return `${fps} fps`;
}

export function MediaInfoPanel({ metadata, summary }: { metadata: MediaMetadata; summary?: SessionSummary | null }) {
  return (
    <div>
      <div className="insp-group-head"><span>文件与容器</span><span className="insp-group-hint">真实 FFprobe 读取</span></div>
      <div className="ledger-row"><span className="lk">文件名</span><span className="lv mono-wrap">{metadata.fileName}</span></div>
      <div className="ledger-row"><span className="lk">文件大小</span><span className="lv va-mono">{formatBytes(metadata.fileSizeBytes)}</span></div>
      <div className="ledger-row"><span className="lk">容器格式</span><span className="lv">{orNa(metadata.formatName)}</span></div>
      <div className="ledger-row"><span className="lk">容器时长</span><span className="lv va-mono">{metadata.containerDurationSec ? `${formatClock(metadata.containerDurationSec, 3)}（${metadata.containerDurationSec.toFixed(3)}s）` : '未标注'}</span></div>
      <div className="ledger-row"><span className="lk">文件平均码率</span><span className="lv va-mono">{metadata.fileAvgMbpsFromBytes ? `${metadata.fileAvgMbpsFromBytes.toFixed(3)} Mbps` : '未标注'}</span></div>
      <p className="va-subtle ledger-subnote">文件平均码率 = 文件总字节 × 8 / 容器时长（含封装开销），与下方视频/音频数据包码率分开计算。</p>

      {summary && (
        <>
          <div className="insp-group-head"><span>数据完整性计数</span><span className="insp-group-hint">{summary.basis.toUpperCase()}</span></div>
          <div className="ledger-row"><span className="lk">已聚合数据包</span><span className="lv va-mono">{summary.totalPackets.toLocaleString()}</span></div>
          <div className="ledger-row"><span className="lk">时间戳回退包数</span><span className="lv va-mono">{summary.dtsFallbackPackets}</span></div>
          <div className="ledger-row"><span className="lk">无法归桶包（已披露）</span><span className="lv va-mono">{summary.unassignedPackets}（{formatBytes(summary.unassignedBytes)}）</span></div>
          <div className="ledger-row"><span className="lk">DTS 跳变/断档次数</span><span className="lv va-mono">{summary.discontinuities.length}</span></div>
        </>
      )}

      {metadata.videoStreams.map((v, idx) => (
        <StreamBlock key={v.index} title={`视频流 #${idx}（index=${v.index}）`} rows={[
          ['编码', orNa(v.codecName, v.profile ? ` · ${v.profile}` : '')],
          ['分辨率', v.width && v.height ? `${v.width}×${v.height}` : '未标注'],
          ['帧率 avg / r', `${v.avgFrameRate || '—'} / ${v.rFrameRate || '—'}`],
          ['像素格式', orNa(v.pixFmt)],
          ['位深', v.bitDepth ? `${v.bitDepth} bit` : '未标注'],
          ['色彩空间', orNa(v.colorSpace)],
          ['HDR / 传递', v.hdrHint || '未标注'],
          ['时间基准', orNa(v.timeBase)],
        ]} />
      ))}

      {metadata.audioStreams.map((a, idx) => (
        <StreamBlock key={a.index} title={`音频流 #${idx}（index=${a.index}）`} rows={[
          ['编码', orNa(a.codecName)],
          ['码率（容器声明）', a.reportedBitRate ? `${(a.reportedBitRate / 1000).toFixed(1)} kbps` : '未标注'],
          ['采样率', a.sampleRate ? `${a.sampleRate} Hz` : '未标注'],
          ['声道', a.channels ? `${a.channels}${a.channelLayout ? ` (${a.channelLayout})` : ''}` : '未标注'],
          ['语言标签', orNa(a.language)],
        ]} />
      ))}

      {metadata.otherStreamCount > 0 && (
        <p className="va-subtle ledger-subnote">另有 {metadata.otherStreamCount} 条字幕/数据/附件流（未计入视音频码率曲线）。</p>
      )}

      {summary && summary.stderrWarnings.length > 0 && (
        <>
          <div className="insp-group-head"><span>FFprobe 警告 / 提示</span><span className="va-badge va-badge--caution">{summary.stderrWarnings.length}</span></div>
          <div className="warning-list">
            {summary.stderrWarnings.slice(0, 8).map((w, i) => <div className="warning-line" key={i}>{w}</div>)}
          </div>
        </>
      )}
    </div>
  );
}

function StreamBlock({ title, rows }: { title: string; rows: Array<[string, string]> }) {
  return (
    <>
      <div className="insp-group-head"><span>{title}</span></div>
      {rows.map(([k, v]) => <div className="ledger-row" key={k}><span className="lk">{k}</span><span className="lv mono-wrap">{v}</span></div>)}
    </>
  );
}

export function formatPacketAvgLabel(mbps: number | undefined | null): string {
  return mbps === undefined || mbps === null || !Number.isFinite(mbps) ? '—' : formatMbps(mbps);
}
