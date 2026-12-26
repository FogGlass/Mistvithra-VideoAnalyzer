import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFontStacks, DEFAULT_FONT_PREFS, isValidFontFileName, quoteCssFamily } from '../../src/fonts/fontLogic.ts';

test('default font preferences produce token-equivalent stacks', () => {
  const s = buildFontStacks(DEFAULT_FONT_PREFS);
  assert.ok(s.ui.includes('Segoe UI Variable Text'));
  assert.ok(s.ui.includes('Microsoft YaHei UI'));
  assert.ok(s.mono.includes('Cascadia Mono'));
  assert.ok(s.mono.includes('monospace'));
});

test('Latin-only custom font still appends CJK fallback so Chinese never becomes tofu', () => {
  const prefs = {
    ui: { source: 'custom', family: 'ignored', customFontId: '0123456789abcdef' },
    cjk: { source: 'system', family: 'SimHei' },
    mono: { source: 'system', family: 'Fira Code' },
  };
  const s = buildFontStacks(prefs);
  assert.ok(s.ui.startsWith('"va-custom-0123456789abcdef"'));
  assert.ok(s.ui.includes('"SimHei"'), 'custom CJK fallback font is present in stack');
  assert.ok(s.mono.startsWith('"Fira Code"') && s.mono.includes('"SimHei"'));
  // Injection quotes stripped by quoteCssFamily
  assert.equal(quoteCssFamily('evil"; background: red; x="'), '"evil background: red x="');
});

test('duplicate fallback entries deduplicated and font file extensions filtered', () => {
  const prefs = {
    ui: { source: 'system', family: 'Microsoft YaHei UI' },
    cjk: { source: 'system', family: 'Microsoft YaHei UI' },
    mono: { source: 'system', family: 'Consolas' },
  };
  const s = buildFontStacks(prefs);
  const occurrences = s.ui.split(',').map((x) => x.trim().toLowerCase()).filter((x) => x === '"microsoft yahei ui"').length;
  assert.equal(occurrences, 1);
  assert.ok(isValidFontFileName('a.ttf'));
  assert.ok(isValidFontFileName('b.WOFF2'));
  assert.ok(!isValidFontFileName('a.exe'));
});
