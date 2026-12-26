import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const WORKSPACE_ROOT = path.resolve(PKG_DIR, '..', '..');

export const COMPONENT_PREFIX = {
  button: 'btn',
  input: 'input',
  menu: 'menu',
  modal: 'modal',
  segmented: 'seg',
  tabs: 'tabs',
  table: 'table',
  badge: 'badge',
  tooltip: 'tooltip',
  progress: 'progress',
  statStrip: 'stat',
  chart: 'chart',
};

export const INSTALLER_PREFIX = {
  window: 'inst-window',
  sidebar: 'inst-sidebar',
  content: 'inst-content',
  progress: 'inst-progress',
  ffmpeg: 'inst-ffmpeg',
  uninstall: 'inst-uninstall',
  update: 'inst-update',
};

export function readTokens() {
  return JSON.parse(fs.readFileSync(path.join(PKG_DIR, 'tokens.json'), 'utf8'));
}

export function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function kebab(value) {
  return String(value)
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

export function getByPath(object, dottedPath) {
  return dottedPath.split('.').reduce((acc, key) => {
    if (acc === undefined || acc === null || !(key in Object(acc))) {
      throw new Error(`Token reference not found: ${dottedPath} (missing segment "${key}")`);
    }
    return acc[key];
  }, object);
}

export function refToTarget(ref, themeName) {
  if (!ref.startsWith('$')) throw new Error(`Invalid reference: ${ref}`);
  const body = ref.slice(1);
  if (body.startsWith('shared.')) return `shared.${body.slice('shared.'.length)}`;
  if (body.startsWith('color.') || body.startsWith('shadow.')) {
    return `themes.${themeName}.${body}`;
  }
  throw new Error(`Unsupported token reference root: ${ref} (allowed: $shared.*, $color.*, $shadow.*)`);
}

export function refToCssVar(ref) {
  const [group, ...rest] = ref.slice(1).split('.');
  if (group === 'shared') {
    if (rest.length !== 2) throw new Error(`Shared token ref must be $shared.<group>.<key>: ${ref}`);
    return `var(--va-${kebab(rest[0])}-${kebab(rest[1])})`;
  }
  if (group === 'color' || group === 'shadow') {
    if (rest.length !== 1) throw new Error(`Theme token ref must be $${group}.<key>: ${ref}`);
    return `var(--va-${group}-${kebab(rest[0])})`;
  }
  throw new Error(`Unsupported reference for CSS: ${ref}`);
}

export function resolveValue(value, root, themeName, stack = []) {
  if (typeof value === 'string' && value.startsWith('$')) {
    if (stack.includes(value)) throw new Error(`Circular token reference: ${[...stack, value].join(' -> ')}`);
    const targetPath = refToTarget(value, themeName);
    const target = getByPath(root, targetPath);
    return resolveValue(target, root, themeName, [...stack, value]);
  }
  if (Array.isArray(value)) return value.map((v) => resolveValue(v, root, themeName, stack));
  if (isObject(value)) {
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      out[key] = resolveValue(child, root, themeName, stack);
    }
    return out;
  }
  return value;
}

function emitSharedCss(node, cssPath, lines) {
  for (const [key, value] of Object.entries(node)) {
    const nextPath = [...cssPath, key];
    if (isObject(value)) {
      emitSharedCss(value, nextPath, lines);
    } else if (Array.isArray(value) || typeof value === 'boolean' || typeof value === 'number') {
      // Non-CSS helper values (arrays, numeric chart options, booleans) stay in TS/JS output only.
      continue;
    } else {
      const name = `--va-${nextPath.map(kebab).join('-')}`;
      lines.push(`  ${name}: ${value};`);
    }
  }
}

function emitThemeGroupCss(node, group, lines) {
  for (const [key, value] of Object.entries(node)) {
    if (isObject(value)) {
      emitThemeGroupCss(value, group, lines);
    } else {
      const cssValue = typeof value === 'string' && value.startsWith('$') ? refToCssVar(value) : value;
      lines.push(`  --va-${group}-${kebab(key)}: ${cssValue};`);
    }
  }
}

export function themeCssDeclarations(tokens, themeName) {
  const lines = [];
  emitThemeGroupCss(tokens.themes[themeName].color, 'color', lines);
  emitThemeGroupCss(tokens.themes[themeName].shadow, 'shadow', lines);

  for (const [group, subtree] of Object.entries(tokens.components)) {
    const prefix = COMPONENT_PREFIX[group];
    if (!prefix) throw new Error(`Missing COMPONENT_PREFIX for ${group}`);
    for (const [key, value] of Object.entries(subtree)) {
      if (isObject(value)) throw new Error(`Nested component objects are not supported at ${group}.${key}`);
      if (typeof value === 'string') {
        lines.push(`  --va-${prefix}-${kebab(key)}: ${value.startsWith('$') ? refToCssVar(value) : value};`);
      }
    }
  }

  for (const [group, subtree] of Object.entries(tokens.installer)) {
    const prefix = INSTALLER_PREFIX[group];
    if (!prefix) throw new Error(`Missing INSTALLER_PREFIX for ${group}`);
    for (const [key, value] of Object.entries(subtree)) {
      if (isObject(value)) throw new Error(`Nested installer objects are not supported at ${group}.${key}`);
      if (typeof value === 'string') {
        lines.push(`  --va-${prefix}-${kebab(key)}: ${value.startsWith('$') ? refToCssVar(value) : value};`);
      }
    }
  }
  return lines;
}

export function sharedCssDeclarations(tokens) {
  const lines = [];
  emitSharedCss(tokens.shared, [], lines);
  return lines;
}

export function buildCss(tokens) {
  const shared = sharedCssDeclarations(tokens);
  const dark = themeCssDeclarations(tokens, 'dark');
  const light = themeCssDeclarations(tokens, 'light');
  return [
    '/* AUTO-GENERATED from packages/design-tokens/tokens.json. Do not edit by hand. */',
    ':root {',
    '  color-scheme: dark;',
    ...shared,
    '}',
    '',
    ':root,',
    '[data-theme="dark"] {',
    '  color-scheme: dark;',
    ...dark,
    '}',
    '',
    '[data-theme="light"] {',
    '  color-scheme: light;',
    ...light,
    '}',
    '',
    '@media (prefers-color-scheme: light) {',
    '  [data-theme="system"] {',
    '    color-scheme: light;',
    ...light.map((line) => `  ${line}`),
    '  }',
    '}',
    '',
  ].join('\n');
}

function parseRgb(color) {
  if (typeof color !== 'string') throw new Error(`Expected color string, got ${color}`);
  const value = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(value)) {
    return {
      r: parseInt(value.slice(1, 3), 16),
      g: parseInt(value.slice(3, 5), 16),
      b: parseInt(value.slice(5, 7), 16),
      a: 1,
    };
  }
  const rgba = value.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/);
  if (rgba) {
    return { r: +rgba[1], g: +rgba[2], b: +rgba[3], a: rgba[4] === undefined ? 1 : +rgba[4] };
  }
  throw new Error(`Unsupported color format: ${color}`);
}

export function composite(fg, bg) {
  const f = parseRgb(fg);
  const b = parseRgb(bg);
  const alpha = f.a + b.a * (1 - f.a);
  const channel = (fc, bc) => (alpha === 0 ? 0 : (fc * f.a + bc * b.a * (1 - f.a)) / alpha);
  const toHex = (n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0').toUpperCase();
  return `#${toHex(channel(f.r, b.r))}${toHex(channel(f.g, b.g))}${toHex(channel(f.b, b.b))}`;
}

function relativeLuminance(rgb) {
  const linear = [rgb.r, rgb.g, rgb.b].map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

export function contrastRatio(fg, bg, bgBase = '#FFFFFF') {
  const solidBg = bg.startsWith('rgba') ? composite(bg, bgBase) : bg;
  const solidFg = fg.startsWith('rgba') ? composite(fg, solidBg) : fg;
  const l1 = relativeLuminance(parseRgb(solidFg));
  const l2 = relativeLuminance(parseRgb(solidBg));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function srgbToLab(hex) {
  const { r, g, b } = parseRgb(hex);
  const lin = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  const [rl, gl, bl] = lin;
  let x = (rl * 0.4124 + gl * 0.3576 + bl * 0.1805) / 0.95047;
  let y = rl * 0.2126 + gl * 0.7152 + bl * 0.0722;
  let z = (rl * 0.0193 + gl * 0.1192 + bl * 0.9505) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  x = f(x);
  y = f(y);
  z = f(z);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

export function deltaE76(colorA, colorB) {
  const a = srgbToLab(colorA);
  const b = srgbToLab(colorB);
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
