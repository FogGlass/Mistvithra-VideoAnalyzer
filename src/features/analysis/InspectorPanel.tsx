import React from 'react';
import type { AnalysisController } from './useAnalysisSession';
import { formatBytes, formatClock } from './chartMath';
import { MediaInfoPanel } from './MediaInfoPanel';

export type InspectorTab = 'detail' | 'peaks' | 'codec';

export function InspectorPanel({ ctrl, tab, setTab }: { ctrl: AnalysisController; tab: InspectorTab; setTab: (t: InspectorTab) => void }) {
  const { summary, intervalStats, probeBucket } = ctrl;
  return (
    <aside className="inspector" aria-label="详情与峰值面板">
      <div className="va-tabs inspector-tabs" role="tablist">
        <button className="va-tab" type="button" role="tab" aria-selected={tab === 'detail'} onClick={() => setTab('detail')}>详情与区间</button>
        <button className="va-tab" type="button" role="tab" aria-selected={tab === 'peaks'} onClick={() => setTab('peaks')}>峰值分析</button>
        <button className="va-tab" type="button" role="tab" aria-selected={tab === 'codec'} onClick={() => setTab('codec')}>编码参数</button>
      </div>

      <div className="inspector-body va-scroll">
        {tab === 'detail' && (
          <>
            <div className="insp-group-head"><span>时间探针</span><span className="insp-group-hint">{probeBucket ? (probeBucket.videoBytes === 0 ? '断档空桶' : '桶均值') : '移到曲线上'}</span></div>
            <div className="ledger-row"><span className="lk">时间桶区间</span><span className="lv va-mono">{probeBucket ? `${formatClock(probeBucket.start, 3)} – ${formatClock(probeBucket.end, 3)}` : '—'}</span></div>
            <div className="ledger-row"><span className="lk">视频码率</span><span className="lv va-mono">{probeBucket ? `${probeBucket.videoMbps.toFixed(3)} Mbps` : '—'}</span></div>
            <div className="ledger-row"><span className="lk">音频码率</span><span className="lv va-mono">{probeBucket ? `${probeBucket.audioKbps.toFixed(2)} kbps` : '—'}</span></div>
            <div className="ledger-row"><span className="lk">所选流合计</span><span className="lv va-mono">{probeBucket ? `${probeBucket.totalMbps.toFixed(3)} Mbps` : '—'}</span></div>
            <div className="ledger-row"><span className="lk">桶内包数（视/音）</span><span className="lv va-mono">{probeBucket ? `${probeBucket.videoPackets} / ${probeBucket.audioPackets}` : '—'}</span></div>
            <div className="ledger-row"><span className="lk">关键帧标记</span><span className="lv">{probeBucket ? (probeBucket.keyframePackets > 0 ? `关键帧包 K ×${probeBucket.keyframePackets}` : '非 K（P/B 需帧扫描）') : '—'}</span></div>

            <div className="insp-group-head"><span>区间统计（后端精确聚合）</span><span className={`va-badge${ctrl.selection ? ' va-badge--accent' : ''}`}>{ctrl.selection ? '选区' : summary ? '全片' : '未载入'}</span></div>
            <div className="ledger-row"><span className="lk">区间时长</span><span className="lv va-mono">{intervalStats ? `${intervalStats.durationSec.toFixed(3)} s` : '—'}</span></div>
            <div className="ledger-row"><span className="lk">视频包均值</span><span className="lv va-mono is-emphasis">{intervalStats ? `${intervalStats.videoAvgMbps.toFixed(3)} Mbps` : '—'}</span></div>
            <div className="ledger-row"><span className="lk">音频包均值</span><span className="lv va-mono">{intervalStats ? `${intervalStats.audioAvgKbps.toFixed(2)} kbps` : '—'}</span></div>
            <div className="ledger-row"><span className="lk">合计包均值</span><span className="lv va-mono is-emphasis">{intervalStats ? `${intervalStats.totalAvgMbps.toFixed(3)} Mbps` : '—'}</span></div>
            <div className="ledger-row"><span className="lk">视频桶峰值</span><span className="lv va-mono">{intervalStats ? `${intervalStats.peakVideoBucketMbps.toFixed(2)} Mbps @ ${formatClock(intervalStats.peakVideoBucketTime, 1)}` : '—'}</span></div>
            <div className="ledger-row"><span className="lk">最低（不含断档）</span><span className="lv va-mono">{intervalStats ? `${intervalStats.minVideoBucketMbps.toFixed(3)} Mbps` : '—'}</span></div>
            <div className="ledger-row"><span className="lk">数据包总字节</span><span className="lv va-mono">{intervalStats ? formatBytes(intervalStats.videoBytes + intervalStats.audioBytes) : '—'}</span></div>
            <div className="ledger-row"><span className="lk">数据包总数</span><span className="lv va-mono">{intervalStats ? (intervalStats.videoPackets + intervalStats.audioPackets).toLocaleString() : '—'}</span></div>
            <div className="ledger-row"><span className="lk">关键帧包数</span><span className="lv va-mono">{intervalStats ? `${intervalStats.keyframePackets}（空桶 ${intervalStats.zeroVideoBuckets}）` : '—'}</span></div>
            <div className="ledger-row"><span className="lk">相邻关键帧均距</span><span className="lv va-mono">{intervalStats?.avgKeyframeIntervalSec != null ? `${intervalStats.avgKeyframeIntervalSec.toFixed(3)} s` : '—'}</span></div>

            <p className="insp-note">口径：桶码率 = 桶内包字节 × 8 / 桶时长，非单帧瞬时值。flags 只可靠标识关键帧 K，P/B 请在左侧“帧与 GOP 分析”执行真实帧扫描查看。区间统计由 Rust 后端对完整精度桶直接求和，不用抽稀点估算。</p>
          </>
        )}

        {tab === 'peaks' && (
          <>
            <div className="peak-filter-row">
              <div className="va-segmented" style={{ width: '100%' }}>
                {([['top', 'Top 峰值'], ['jump', '突增位置'], ['fluct', '波动最剧']] as const).map(([k, label]) => (
                  <button key={k} type="button" className="va-segmented__item peak-mode-btn" aria-pressed={ctrl.peakMode === k} onClick={() => ctrl.setPeakMode(k)}>{label}</button>
                ))}
              </div>
            </div>
            <p className="panel-caption">当前可视窗口内由后端计算 · 点击行聚焦并选中区间（突增排除断档恢复假突增）</p>
            <div className="peak-list">
              {ctrl.peakItems.map((it, idx) => {
                const isFluct = it.kind === 'fluct';
                const isJump = it.kind === 'jump';
                return (
                  <button key={`${it.kind}-${it.timeSec}-${idx}`} type="button" className="peak-row" onClick={() => ctrl.locatePeak(it)}>
                    <div>
                      <div className="peak-time va-mono">{formatClock(it.timeSec, isFluct ? 0 : 2)}{isFluct ? ` – ${formatClock(it.endSec, 0)}` : ''}</div>
                      <div className="peak-sub">
                        {isJump ? `突增 +${(it.delta ?? 0).toFixed(2)} Mbps` : isFluct ? `均值 ${(it.mean ?? it.value).toFixed(2)} Mbps · σ ${(it.stdDev ?? 0).toFixed(2)}` : `桶峰值 · 点击定位`}
                      </div>
                    </div>
                    <div className="va-num"><span className="peak-val va-mono">{isFluct ? (it.cv ?? 0).toFixed(2) : it.value.toFixed(2)}</span><span className="peak-unit">{isFluct ? 'CV' : 'Mbps'}</span></div>
                  </button>
                );
              })}
              {!ctrl.peakItems.length && <div className="va-subtle font-empty">{summary ? '当前窗口未检出符合条件的位置' : '请先导入视频并完成分析'}</div>}
            </div>
          </>
        )}

        {tab === 'codec' && (
          summary ? <MediaInfoPanel metadata={summary.metadata} summary={summary} /> : <p className="va-subtle font-empty">导入视频后显示 FFprobe 真实编码参数。</p>
        )}
      </div>
    </aside>
  );
}
