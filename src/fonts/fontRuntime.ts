import type { CustomFont, FontPreferences } from '../types/media';
import { buildFontStacks } from './fontLogic';

const loadedFaces = new Map<string, FontFace>();

export function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const buf = new ArrayBuffer(bin.length);
  const view = new Uint8Array(buf);
  for (let i = 0; i < bin.length; i += 1) view[i] = bin.charCodeAt(i);
  return buf;
}

export function base64FromArrayBuffer(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export async function loadCustomFontFace(cf: CustomFont, readB64: (id: string) => Promise<string>): Promise<boolean> {
  if (loadedFaces.has(cf.cssFamily)) {
    try { await loadedFaces.get(cf.cssFamily)!.load(); return true; } catch { loadedFaces.delete(cf.cssFamily); }
  }
  try {
    const b64 = await readB64(cf.id);
    const face = new FontFace(cf.cssFamily, base64ToArrayBuffer(b64), { style: 'normal', weight: '100 900', display: 'swap' });
    const loaded = await face.load();
    document.fonts.add(loaded);
    loadedFaces.set(cf.cssFamily, loaded);
    return true;
  } catch (err) {
    console.warn('FontFace load failed for', cf.family, err);
    return false;
  }
}

export async function loadReferencedCustomFonts(prefs: FontPreferences, customFonts: CustomFont[], readB64: (id: string) => Promise<string>): Promise<void> {
  const ids = new Set<string>();
  for (const slot of [prefs.ui, prefs.cjk, prefs.mono]) {
    if (slot.source === 'custom' && slot.customFontId) ids.add(slot.customFontId);
  }
  await Promise.all(customFonts.filter((c) => ids.has(c.id)).map((c) => loadCustomFontFace(c, readB64)));
}

export function applyFontStacksToDom(prefs: FontPreferences): { ui: string; cjk: string; mono: string } {
  const stacks = buildFontStacks(prefs);
  const root = document.documentElement;
  root.style.setProperty('--va-font-family-ui', stacks.ui);
  root.style.setProperty('--va-font-family-mono', stacks.mono);
  root.style.setProperty('--va-runtime-cjk-font', stacks.cjk);
  return stacks;
}

export function clearFontStacksFromDom(): void {
  const root = document.documentElement;
  root.style.removeProperty('--va-font-family-ui');
  root.style.removeProperty('--va-font-family-mono');
  root.style.removeProperty('--va-runtime-cjk-font');
}

export function measureIsMonospace(fontFamilyCss: string): boolean {
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    ctx.font = `14px ${fontFamilyCss}`;
    const w1 = ctx.measureText('iiiiiiiiii').width;
    const w2 = ctx.measureText('WWWWWWWWWW').width;
    return w1 > 0 && Math.abs(w1 - w2) < 0.6;
  } catch {
    return false;
  }
}
