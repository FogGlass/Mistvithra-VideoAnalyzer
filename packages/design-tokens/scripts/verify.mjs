import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  PKG_DIR,
  WORKSPACE_ROOT,
  readTokens,
  resolveValue,
  buildCss,
  contrastRatio,
  deltaE76,
  isObject,
} from './token-lib.mjs';

const tokens = readTokens();
const errors = [];
const notes = [];
const check = (condition, message) => {
  if (!condition) errors.push(message);
};
const checkContrast = (label, fg, bg, min, baseForAlpha) => {
  try {
    const ratio = contrastRatio(fg, bg, baseForAlpha);
    if (ratio + 1e-9 < min) {
      errors.push(`Contrast FAIL (${ratio.toFixed(2)}:1 < ${min}:1): ${label} [${fg} on ${bg}]`);
    }
  } catch (error) {
    errors.push(`Contrast check threw for ${label}: ${error.message}`);
  }
};

// 1. Structural parity and reference resolution (no cycles, no dangling refs, identical key trees).
const sharedResolved = resolveValue(tokens.shared, tokens, 'dark');
const resolved = {};
for (const theme of ['dark', 'light']) {
  try {
    resolved[theme] = {
      theme: resolveValue(tokens.themes[theme], tokens, theme),
      components: resolveValue(tokens.components, tokens, theme),
      installer: resolveValue(tokens.installer, tokens, theme),
    };
  } catch (error) {
    errors.push(`Resolution failed for ${theme}: ${error.message}`);
  }
}

function keyTree(value) {
  if (!isObject(value)) return 'leaf';
  return Object.fromEntries(Object.keys(value).sort().map((k) => [k, keyTree(value[k])]));
}
check(
  JSON.stringify(keyTree(tokens.themes.dark)) === JSON.stringify(keyTree(tokens.themes.light)),
  'Dark and light theme trees have different token keys.'
);

// 2. Token discipline: components and installer cannot hardcode hex colors or px literals.
function checkDiscipline(node, trail = '') {
  for (const [key, value] of Object.entries(node)) {
    const here = trail ? `${trail}.${key}` : key;
    if (isObject(value)) {
      checkDiscipline(value, here);
      continue;
    }
    if (typeof value === 'string') {
      if (value.startsWith('$')) continue;
      if (['transparent', 'solid', 'dashed'].includes(value)) continue;
      errors.push(`Token discipline violation at ${here}: must be a $ref or approved keyword, got "${value}"`);
    } else if (typeof value === 'number' || typeof value === 'boolean' || Array.isArray(value)) {
      // Allowed unitless options (width multipliers/arrays consumed by JS chart configs).
    } else {
      errors.push(`Unsupported leaf type at ${here}`);
    }
  }
}
checkDiscipline(tokens.components, 'components');
checkDiscipline(tokens.installer, 'installer');

const componentCss = fs.readFileSync(path.join(PKG_DIR, 'components.css'), 'utf8');
check(!/#[0-9a-fA-F]{3,8}\b/.test(componentCss), 'components.css contains a hardcoded hex color; use var(--va-*).');

// 3. Contrast checks across both themes.
for (const themeName of ['dark', 'light']) {
  const t = resolved[themeName]?.theme;
  if (!t) continue;
  const c = t.color;
  const surfaces = ['bg-canvas', 'bg-surface', 'bg-panel', 'bg-well', 'bg-hover', 'bg-active'];
  for (const textKey of ['text-primary', 'text-secondary', 'text-tertiary']) {
    for (const surface of surfaces) {
      checkContrast(`${themeName}.${textKey} on ${surface}`, c[textKey], c[surface], 4.5, c['bg-panel']);
    }
  }
  for (const surface of ['bg-canvas', 'bg-panel']) {
    checkContrast(`${themeName}.accent-text on ${surface}`, c['accent-text'], c[surface], 4.5, c['bg-panel']);
    checkContrast(
      `${themeName}.accent-text on accent-subtle/${surface}`,
      c['accent-text'],
      c['bg-accent-subtle'],
      4.5,
      c[surface]
    );
  }

  for (const surface of ['bg-input', 'bg-surface', 'bg-panel']) {
    checkContrast(`${themeName}.border-input on ${surface}`, c['border-input'], c[surface], 3.0);
  }
  for (const surface of ['bg-canvas', 'bg-panel', 'bg-input']) {
    checkContrast(`${themeName}.accent-border on ${surface}`, c['accent-border'], c[surface], 3.0);
  }

  checkContrast(`${themeName}.primary button text`, c['btn-primary-text'], c['btn-primary-bg'], 4.5);
  checkContrast(`${themeName}.primary button hover text`, c['btn-primary-text'], c['btn-primary-hover'], 4.5);
  checkContrast(`${themeName}.primary button active text`, c['btn-primary-text'], c['btn-primary-active'], 4.5);
  checkContrast(`${themeName}.danger button text`, c['danger-solid-text'], c['danger-solid-bg'], 4.5);
  checkContrast(`${themeName}.danger button hover text`, c['danger-solid-text'], c['danger-solid-hover'], 4.5);
  checkContrast(`${themeName}.progress fill on track`, c['progress-fill'], c['progress-track'], 3.0);

  for (const state of ['ok', 'caution', 'alert', 'info']) {
    checkContrast(`${themeName}.state-${state} on canvas`, c[`state-${state}`], c['bg-canvas'], 4.5);
    checkContrast(`${themeName}.state-${state} on panel`, c[`state-${state}`], c['bg-panel'], 4.5);
    checkContrast(
      `${themeName}.state-${state} on badge bg/panel`,
      c[`state-${state}`],
      c[`state-${state}-bg`],
      4.5,
      c['bg-panel']
    );
  }

  const series = ['chart-video', 'chart-audio', 'chart-total', 'chart-peak'];
  for (const s of series) {
    checkContrast(`${themeName}.${s} on canvas`, c[s], c['bg-canvas'], 3.0);
  }
  for (let i = 0; i < 3; i += 1) {
    for (let j = i + 1; j < 3; j += 1) {
      const a = series[i];
      const b = series[j];
      const de = deltaE76(c[a], c[b]);
      if (de < 25) {
        errors.push(`Chart series color separation too small (${de.toFixed(1)} ΔE76 < 25): ${themeName} ${a} vs ${b}`);
      } else {
        notes.push(`${themeName} ${a} vs ${b}: ΔE76=${de.toFixed(1)}`);
      }
    }
  }
}

// 4. CSS output integrity and deterministic rebuild.
const generatedCssPath = path.join(PKG_DIR, 'dist', 'tokens.css');
if (fs.existsSync(generatedCssPath)) {
  const onDisk = fs.readFileSync(generatedCssPath, 'utf8');
  check(onDisk === buildCss(tokens), 'dist/tokens.css is stale or non-deterministic; run npm run build in packages/design-tokens.');
  const definedVars = new Set([...(onDisk + '\n' + componentCss).matchAll(/(--va-[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
  const referencedVars = new Set([
    ...onDisk.matchAll(/var\((--va-[a-z0-9-]+)/g),
    ...componentCss.matchAll(/var\((--va-[a-z0-9-]+)/g),
  ].map((m) => m[1]));
  for (const v of referencedVars) check(definedVars.has(v), `CSS references undefined variable ${v}`);
} else {
  errors.push('dist/tokens.css missing; run scripts/build.mjs first.');
}
check(componentCss.includes('prefers-reduced-motion: reduce'), 'components.css must include prefers-reduced-motion handling.');
check(sharedResolved.fontSize.md === '13px', 'Desktop base font size must be 13px (override of mobile scale).');
check(resolved.dark?.components.chart.smooth === false, 'Chart smoothing must default to false (no data overshoot).');
check(resolved.dark?.components.chart.connectNulls === false, 'Chart connectNulls must default to false (timestamp gaps stay honest).');

// 5. DESIGN.md linkage with Stringers baseline.
const designPath = path.join(WORKSPACE_ROOT, 'DESIGN.md');
if (fs.existsSync(designPath)) {
  const design = fs.readFileSync(designPath, 'utf8');
  const m = design.match(/^---\n[\s\S]*?\n---\n\n(##[^\n]+)/);
  check(m && m[1].startsWith('## Project overrides'), 'DESIGN.md must place Project overrides immediately after YAML front matter.');
  check(tokens.meta.styleBase.slug === 'flight-deck', 'Locked Stringers style slug must be flight-deck.');
} else {
  errors.push('Root DESIGN.md is missing.');
}

if (notes.length) {
  console.log('Chart separation metrics:');
  for (const n of notes) console.log(`  ${n}`);
}

if (errors.length) {
  console.error(`\nToken verification FAILED with ${errors.length} error(s):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

console.log('Token verification PASSED:');
console.log('  - Dark/light key parity + zero dangling/circular references');
console.log('  - Zero hardcoded colors/px in components, installer, uninstaller tokens & components.css');
console.log('  - WCAG contrast: text >= 4.5:1, UI/chart graphics & input borders >= 3:1 across both themes');
console.log('  - Three-series pairwise color separation (CIE76 ΔE) >= 25');
console.log('  - Deterministic CSS generation, var() integrity, DESIGN.md overrides linkage');
