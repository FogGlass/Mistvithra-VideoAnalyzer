import type { FfmpegStatus, FfmpegProgress } from '../types/media';

export type MaintMode = 'install' | 'update' | 'repair' | 'uninstall';

export interface UninstallCategoryPlan {
  id: string;
  label: string;
  paths: string[];
  bytes: number;
  isProtected: boolean;
  remove: boolean;
}

export interface InstallationSummary {
  installDir: string;
  isManagedInstall: boolean;
  version: string | null;
  programFiles: number;
  protectedDataSizes: UninstallCategoryPlan[];
}

export interface MaintContext {
  mode: MaintMode;
  installDir: string;
  dataDir: string;
  settingsFile: string;
  appVersion: string;
  payloadPath: string | null;
  payloadSha256: string | null;
  installation: InstallationSummary | null;
  ffmpegStatus: FfmpegStatus;
  publicKeyText: string | null;
  allowUnsignedTest: boolean;
  embeddedAvailable: boolean;
  embeddedVersion: string | null;
  embeddedSha256: string | null;
  embeddedUncompressedBytes: number;
}

export interface DiskInfo {
  availableBytes: number;
  requiredBytes: number;
  enough: boolean;
}

export interface PayloadInspection {
  zipPath: string;
  sizeBytes: number;
  sha256: string;
  manifestVersion: string | null;
  fileCount: number;
  sidecarSha256: string | null;
  sidecarMatches: boolean;
  error: string | null;
  uncompressedBytes: number;
}

export interface PayloadSidecars {
  signatureText: string | null;
  publicKeyText: string | null;
  minisigPath: string | null;
}

export interface InstallProgress {
  stage: string; // init | check_env | prepare | install_main | shortcuts | complete
  percent: number | null;
  message: string;
  filesDone: number;
  filesTotal: number;
}

export interface InstallReport {
  installDir: string;
  version: string;
  filesInstalled: number;
  shortcutsCreated: number;
  registryRegistered: boolean;
  notes: string[];
}

export interface UninstallSelection {
  removeShortcuts: boolean;
  removeFfmpeg: boolean;
  removeSettings: boolean;
  removeRecords: boolean;
  removeExports: boolean;
  removeCache: boolean;
  removeLogs: boolean;
  confirmText: string;
}

export interface UninstallProgress {
  stage: string; // closing_program | removing_program_files | cleaning_shortcuts | processing_user_data | completed
  label: string;
  percent: number;
  message: string;
}

export interface UninstallReport {
  removed: string[];
  preserved: string[];
  errors: string[];
  notes: string[];
  installDirRemainingItems: string[];
}

export interface InstallFinishedEvent {
  report: InstallReport;
  ffmpegPending: boolean;
}

export interface MaintFfmpegFinishedEvent {
  ok: boolean;
  status: FfmpegStatus;
  error: { code: string; message: string } | null;
}

export interface MaintErrorEvent {
  error: { code: string; message: string };
}

export interface UninstallCompletedEvent {
  report: UninstallReport;
  needsHelperExit: boolean;
}

export type { FfmpegProgress, FfmpegStatus };
