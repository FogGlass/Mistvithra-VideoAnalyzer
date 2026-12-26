import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { isTauriRuntime, onBridgeEvent } from '../api/bridge';
import type { Unsubscribe } from '../api/bridge';
import type { UninstallSelection } from './types';

export function maintInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauriRuntime) {
    throw new Error('当前不在 Tauri 桌面容器中，维护程序不会执行任何模拟安装或伪造进度。');
  }
  return invoke<T>(cmd, args);
}

export function onMaintEvent<T>(event: string, cb: (payload: T) => void): Promise<Unsubscribe> {
  return onBridgeEvent<T>(event, cb);
}

export async function pickInstallDirectory(currentDir: string): Promise<string | null> {
  if (!isTauriRuntime) return null;
  const sel = await open({ directory: true, multiple: false, defaultPath: currentDir });
  return typeof sel === 'string' ? sel : null;
}

export async function pickPayloadZip(currentPath: string): Promise<string | null> {
  if (!isTauriRuntime) return null;
  const sel = await open({
    multiple: false,
    defaultPath: currentPath || undefined,
    filters: [{ name: 'Video Analyzer 安装 / 更新负载包', extensions: ['zip'] }],
  });
  return typeof sel === 'string' ? sel : null;
}

export function needsDeleteConfirmation(sel: Omit<UninstallSelection, 'confirmText'>): boolean {
  return sel.removeFfmpeg || sel.removeSettings || sel.removeRecords || sel.removeExports || sel.removeCache || sel.removeLogs;
}
