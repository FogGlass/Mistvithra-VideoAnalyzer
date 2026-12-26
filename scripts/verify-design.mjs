#!/usr/bin/env node
/* One-command verification for Stage-2 design tokens, data math and interactive HTML previews. */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const steps = [
  ['Build tokens (JSON -> CSS / TS / JS)', 'packages/design-tokens/scripts/build.mjs'],
  ['Verify token references, discipline, WCAG contrast & DESIGN.md link', 'packages/design-tokens/scripts/verify.mjs'],
  ['Unit-test bitrate aggregation, conservation & peak math', 'tests/demo-data.test.mjs'],
  ['Run headless Edge E2E (real mouse/keyboard, no-fake-data check & screenshots)', 'tests/preview-e2e.mjs'],
];

for (const [label, rel] of steps) {
  console.log(`\n=== ${label} ===`);
  const r = spawnSync(process.execPath, [path.join(ROOT, rel)], {
    cwd: ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      TEMP: path.join(ROOT, '.tmp', 'edge-e2e-tmp'),
      TMP: path.join(ROOT, '.tmp', 'edge-e2e-tmp'),
    },
  });
  if (r.status !== 0) {
    console.error(`FAILED: ${label} (exit ${r.status})`);
    process.exit(r.status || 1);
  }
}
console.log('\nAll Stage-2 design verification suites passed.');
