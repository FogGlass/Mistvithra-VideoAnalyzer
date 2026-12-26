import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { BitrateChartEngine } from './BitrateChartEngine';
import type { ChartEngineCallbacks, ChartEngineProps } from './BitrateChartEngine';

export interface BitrateChartHandle {
  resetZoom(): void;
  zoomBy(factor: number): void;
  setZoomSeconds(start: number, end: number): void;
  showTipAtBucket(index: number): void;
  focusWindowForBucketTime(timeSec: number): void;
  setSpaceCursor(active: boolean): void;
}

type Props = ChartEngineProps & ChartEngineCallbacks & { sessionKey: string };

export const BitrateChart = forwardRef<BitrateChartHandle, Props>(function BitrateChart(props, ref) {
  const hostRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<BitrateChartEngine | null>(null);
  const cbRef = useRef<ChartEngineCallbacks>({
    onSelectionChange: props.onSelectionChange,
    onVisibleRangeChange: props.onVisibleRangeChange,
    onProbe: props.onProbe,
    onPeakClick: props.onPeakClick,
  });
  cbRef.current = {
    onSelectionChange: props.onSelectionChange,
    onVisibleRangeChange: props.onVisibleRangeChange,
    onProbe: props.onProbe,
    onPeakClick: props.onPeakClick,
  };

  const makeEngineProps = (): ChartEngineProps => ({
    buckets: props.buckets, durationSec: props.durationSec, basis: props.basis, visible: props.visible,
    selection: props.selection, visiblePeaks: props.visiblePeaks, discontinuities: props.discontinuities,
    theme: props.theme, fontUi: props.fontUi, fontMono: props.fontMono,
    showAreaFill: props.showAreaFill, yLogScale: props.yLogScale, bucketLabelSec: props.bucketLabelSec,
  });

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const engine = new BitrateChartEngine(el, makeEngineProps(), cbRef.current);
    engineRef.current = engine;
    engine.update(makeEngineProps(), cbRef.current);
    return () => { engine.dispose(); engineRef.current = null; };
    // Remount chart instance per loaded session; runtime option updates below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.sessionKey]);

  // Full option update (does NOT run on selection-only brush ticks).
  useEffect(() => {
    engineRef.current?.update(makeEngineProps(), cbRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    props.buckets, props.durationSec, props.basis, props.visible, props.visiblePeaks, props.discontinuities,
    props.theme, props.fontUi, props.fontMono, props.showAreaFill, props.yLogScale, props.bucketLabelSec, props.sessionKey,
  ]);

  // Lightweight overlay update for brush drag & selection clear.
  useEffect(() => {
    engineRef.current?.setSelection(props.selection);
  }, [props.selection]);

  useImperativeHandle(ref, () => ({
    resetZoom: () => engineRef.current?.resetZoom(),
    zoomBy: (f) => engineRef.current?.zoomBy(f),
    setZoomSeconds: (s, e) => engineRef.current?.setZoomSeconds(s, e),
    showTipAtBucket: (i) => engineRef.current?.showTipAtBucket(i),
    focusWindowForBucketTime: (t) => {
      const b = props.buckets.find((x) => x.start <= t && t < x.end);
      if (b) engineRef.current?.focusWindowForProbe(b);
    },
    setSpaceCursor: (active) => engineRef.current?.setSpaceCursor(active),
  }), [props.buckets]);

  return (
    <div className="chart-area-inner">
      <div className="lane-tags" aria-hidden="true">
        <span className="lane-tag lane-tag--main">{props.visible.total ? '视频 / 合计 · Mbps' : '视频 · Mbps'}</span>
        {props.visible.audio && <span className="lane-tag lane-tag--audio">音频 · kbps</span>}
      </div>
      <div className="chart-canvas-host" ref={hostRef} data-testid="bitrate-echarts-host" />
    </div>
  );
});
