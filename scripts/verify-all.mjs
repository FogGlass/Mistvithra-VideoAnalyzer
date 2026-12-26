#!/usr/bin/env node
/**
 * Unified verification suite:
 * 1. Design Token build & verifier (references, contrast, no hardcoded hex in component/installer tokens).
 * 2. Frontend CSS audit (zero hex colors and zero dangling var(--va-*) references in src/*.css).
 * 3. Frontend logic unit tests (node --experimental-strip-types --test tests/web/*.test.ts).
 * 4. TypeScript strict check (tsc --noEmit).
 * 5. Rust va-core unit tests (including install/update rollback, DELETE enforcement, minisign, fonts, buckets).
 *
 * Run real-media E2E explicitly via:
 *   node scripts/with-msvc-env.mjs cargo test -p va-core --test real_media_e2e -- --ignored --nocapture --test-threads=1
 * Run release binary GUI E2E via:
 *   node scripts/build-windows.mjs && node tests/desktop/main-release-e2e.mjs && node tests/desktop/maint-release-e2e.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { WORKSPACE, spawnTool } from './msvc-env.mjs';

function step(label, fn) {
  console.log(`\n=== ${label} ===`);
  fn();
}

function walkCss(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkCss(p, out);
    else if (e.name.endsWith('.css')) out.push(p);
  }
  return out;
}

step('1. Design tokens build & verify', () => {
  if (spawnTool('node', ['packages/design-tokens/scripts/build.mjs']) !== 0) process.exit(1);
  if (spawnTool('node', ['packages/design-tokens/scripts/verify.mjs']) !== 0) process.exit(1);
});

step('2. Frontend CSS zero-hex & token reference audit', () => {
  const tokensCss = fs.readFileSync(path.join(WORKSPACE, 'packages', 'design-tokens', 'dist', 'tokens.css'), 'utf8');
  const defined = new Set([...tokensCss.matchAll(/(--va-[a-zA-Z0-9-]+)\s*:/g)].map((m) => m[1]));
  const localAllowed = new Set(['--va-band-pct']);
  const cssFiles = walkCss(path.join(WORKSPACE, 'src'));
  const errors = [];
  for (const f of cssFiles) {
    const txt = fs.readFileSync(f, 'utf8');
    const hexes = [...txt.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0]);
    if (hexes.length) errors.push(`${path.relative(WORKSPACE, f)} contains hex colors: ${hexes.join(', ')}`);
    const used = [...txt.matchAll(/var\(\s*(--va-[a-zA-Z0-9-]+)/g)].map((m) => m[1]);
    for (const u of used) {
      if (!defined.has(u) && !localAllowed.has(u)) errors.push(`${path.relative(WORKSPACE, f)} references undefined token var(${u})`);
    }
  }
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exit(1);
  }
  console.log(`Checked ${cssFiles.length} CSS files: 0 hex literals, 0 undefined token references.`);
});

step('3. Frontend unit tests', () => {
  if (spawnTool('node', ['--experimental-strip-types', '--test', ...fs.readdirSync(path.join(WORKSPACE, 'tests', 'web')).filter((f) => f.endsWith('.test.ts')).map((f) => path.join('tests', 'web', f))]) !== 0) process.exit(1);
});

step('4. TypeScript strict check', () => {
  if (spawnTool('node', ['node_modules/typescript/bin/tsc', '--noEmit', '-p', 'tsconfig.json']) !== 0) process.exit(1);
});

step('5. Rust va-core unit tests (E-drive TEMP/CARGO_HOME)', () => {
  if (spawnTool('cargo', ['test', '-p', 'va-core', '--lib']) !== 0) process.exit(1);
});

console.log('\nALL VERIFY STEPS PASSED.');
