// Pure font-stack & base64 helpers (no DOM/Tauri dependency — unit-tested with node:test).
import type { FontPreferences, FontSlotChoice } from '../types/media';
export type { FontPreferences, FontSlotChoice } from '../types/media';

export const DEFAULT_UI_STACK = '"Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", sans-serif';
export const DEFAULT_MONO_STACK = '"Cascadia Mono", "JetBrains Mono", Consolas, "Microsoft YaHei UI", monospace';
export const DEFAULT_CJK_FAMILY = 'Microsoft YaHei UI';

export function quoteCssFamily(name: string): string {
  const clean = name.replace(/["\\;{}()<>]/g, '').trim();
  if (!clean) return '';
  // CSS identifier or quoted family string — always quote to handle spaces/CJK safely.
  return `"${clean}"`;
}

function slotFamily(slot: FontSlotChoice, defaultFamily: string): string {
  if (slot.source === 'default' || !slot.family.trim()) return defaultFamily;
  if (slot.source === 'custom' && slot.customFontId) {
    // Always bind to collision-safe registered alias rather than arbitrary string.
    return quoteCssFamily(`va-custom-${slot.customFontId}`);
  }
  return quoteCssFamily(slot.family);
}

function dedupeStack(parts: string[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const k = p.trim().toLowerCase();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out.join(', ');
}

export function buildFontStacks(prefs: FontPreferences): { ui: string; cjk: string; mono: string } {
  const cjk = slotFamily(prefs.cjk, quoteCssFamily(DEFAULT_CJK_FAMILY));
  const ui = dedupeStack([
    slotFamily(prefs.ui, quoteCssFamily('Segoe UI Variable Text')),
    prefs.ui.source === 'default' ? quoteCssFamily('Segoe UI') : '',
    cjk,
    '"Microsoft YaHei UI"',
    'sans-serif',
  ]);
  const mono = dedupeStack([
    slotFamily(prefs.mono, quoteCssFamily('Cascadia Mono')),
    prefs.mono.source === 'default' ? '"JetBrains Mono", Consolas' : '',
    cjk,
    'Consolas',
    '"Microsoft YaHei UI"',
    'monospace',
  ]);
  return { ui, cjk, mono };
}

export function isValidFontFileName(name: string): boolean {
  return /\.(ttf|otf|ttc|woff|woff2)$/i.test(name.trim());
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export const DEFAULT_FONT_PREFS: FontPreferences = {
  ui: { source: 'default', family: '' },
  cjk: { source: 'default', family: '' },
  mono: { source: 'default', family: '' },
};
