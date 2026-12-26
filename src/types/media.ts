export type TimeBasis = 'pts' | 'dts';

export interface StreamInfo {
  index: number;
  codecType: string;
  codecName?: string | null;
  codecLongName?: string | null;
  profile?: string | null;
  width?: number | null;
  height?: number | null;
  pixFmt?: string | null;
  bitDepth?: number | null;
  colorSpace?: string | null;
  colorTransfer?: string | null;
  colorPrimaries?: string | null;
  hdrHint?: string | null;
  rFrameRate?: string | null;
  avgFrameRate?: string | null;
  durationSec?: number | null;
  reportedBitRate?: number | null;
  sampleRate?: number | null;
  channels?: number | null;
  channelLayout?: string | null;
  language?: string | null;
  timeBase?: string | null;
  isDefault: boolean;
}

export interface MediaMetadata {
  filePath: string;
  fileName: string;
  fileSizeBytes: number;
  formatName?: string | null;
  formatLongName?: string | null;
  containerDurationSec?: number | null;
  containerReportedBitRate?: number | null;
  fileAvgMbpsFromBytes?: number | null;
  formatTags: Record<string, string>;
  videoStreams: StreamInfo[];
  audioStreams: StreamInfo[];
  otherStreamCount: number;
  defaultVideoIndex?: number | null;
  defaultAudioIndex?: number | null;
  warnings: string[];
}

export interface ViewBucket {
  start: number;
  end: number;
  duration: number;
  videoMbps: number;
  audioKbps: number;
  totalMbps: number;
  videoBytes: number;
  audioBytes: number;
  videoPackets: number;
  audioPackets: number;
  keyframePackets: number;
  videoGap: boolean;
}

export interface Discontinuity {
  streamIndex: number;
  timeSec: number;
  kind: string;
  deltaSec: number;
}

export interface IntervalStats {
  startSec: number;
  endSec: number;
  durationSec: number;
  videoStreamIndex: number;
  audioStreamIndex?: number | null;
  videoBytes: number;
  audioBytes: number;
  videoPackets: number;
  audioPackets: number;
  keyframePackets: number;
  videoAvgMbps: number;
  audioAvgKbps: number;
  totalAvgMbps: number;
  peakVideoBucketMbps: number;
  peakVideoBucketTime: number;
  peakTotalBucketMbps: number;
  minVideoBucketMbps: number;
  zeroVideoBuckets: number;
  avgKeyframeIntervalSec?: number | null;
  keyframeTimesSec: number[];
}

export interface PeakItem {
  kind: string;
  timeSec: number;
  endSec: number;
  value: number;
  delta?: number | null;
  mean?: number | null;
  stdDev?: number | null;
  cv?: number | null;
}

export interface SessionSummary {
  metadata: MediaMetadata;
  durationSec: number;
  fineBucketSec: number;
  basis: TimeBasis;
  unassignedPackets: number;
  unassignedBytes: number;
  dtsFallbackPackets: number;
  totalPackets: number;
  discontinuities: Discontinuity[];
  stderrWarnings: string[];
  analyzedFileSizeBytes: number;
}

export interface AnalysisProgress {
  jobId: string;
  filePath: string;
  phase: string;
  packetsProcessed: number;
  currentTimeSec: number;
  estimatedPercent?: number | null;
  message: string;
}

export interface ViewSeriesResponse {
  effectiveBucketSec: number;
  durationSec: number;
  buckets: ViewBucket[];
}

export interface FpsBucket {
  start: number;
  end: number;
  fps: number;
  frameCount: number;
}

export interface FrameTypeStat {
  frameType: string;
  count: number;
  totalBytes: number;
  avgBytes: number;
}

export interface GopEntry {
  index: number;
  keyframeTimeSec: number;
  endSec: number;
  durationSec: number;
  frameCount: number;
}

export interface FrameAnalysisResult {
  streamIndex: number;
  frameCount: number;
  keyframeCount: number;
  decodedSpanSec: number;
  avgFps?: number | null;
  fpsBuckets: FpsBucket[];
  typeStats: FrameTypeStat[];
  gops: GopEntry[];
  avgGopFrames?: number | null;
  avgGopSec?: number | null;
  minGopSec?: number | null;
  maxGopSec?: number | null;
}

export interface FontSlotChoice {
  source: 'default' | 'preset' | 'system' | 'custom';
  family: string;
  customFontId?: string | null;
}

export interface FontPreferences {
  ui: FontSlotChoice;
  cjk: FontSlotChoice;
  mono: FontSlotChoice;
}

export interface AppSettings {
  theme: string;
  fonts: FontPreferences;
  recentFiles: string[];
  bucketWidthSec: number;
  showAreaFill: boolean;
  yLogScale: boolean;
  preferredVideoStream?: number | null;
  preferredAudioStream?: number | null;
}

export interface CustomFont {
  id: string;
  cssFamily: string;
  family: string;
  fileName: string;
  ext: string;
  sha256: string;
  sizeBytes: number;
  importedAtUnix: number;
}

export interface CoreErrorShape {
  code: string;
  message: string;
}

export interface FfmpegStatus {
  installed: boolean;
  verifiedOk: boolean;
  version?: string | null;
  license?: string | null;
  binDir?: string | null;
  ffmpegExe?: string | null;
  ffprobeExe?: string | null;
  archiveSha256?: string | null;
  sourcePageUrl?: string | null;
  installedAtUnix?: number | null;
  selfTestPassed: boolean;
}

export interface FfmpegProgress {
  stage: string;
  version?: string | null;
  archiveName?: string | null;
  downloadedBytes: number;
  totalBytes?: number | null;
  speedBps: number;
  percent?: number | null;
  sha256Status: string;
  extractedBytes: number;
  filesExtracted: number;
  message: string;
  error?: CoreErrorShape | null;
}

export interface PathsInfo {
  dataDir: string;
  settingsFile: string;
  exportsDir: string;
  ffmpegDir: string;
  fontLibraryDir: string;
  exeDir: string;
}

export function formatCoreError(e: unknown): string {
  if (!e) return '未知错误';
  if (typeof e === 'string') return e;
  if (typeof e === 'object') {
    const obj = e as Record<string, unknown>;
    if (typeof obj.message === 'string') {
      return typeof obj.code === 'string' ? `[${obj.code}] ${obj.message}` : obj.message;
    }
    return JSON.stringify(e);
  }
  return String(e);
}

export function coreErrorCode(e: unknown): string {
  if (e && typeof e === 'object' && typeof (e as Record<string, unknown>).code === 'string') {
    return (e as Record<string, unknown>).code as string;
  }
  return '';
}
