import fs from 'node:fs';
import path from 'node:path';
import { PKG_DIR, readTokens, buildCss, resolveValue } from './token-lib.mjs';

const tokens = readTokens();
const distDir = path.join(PKG_DIR, 'dist');
fs.mkdirSync(distDir, { recursive: true });

const shared = resolveValue(tokens.shared, tokens, 'dark');
const themes = {
  dark: resolveValue(tokens.themes.dark, tokens, 'dark'),
  light: resolveValue(tokens.themes.light, tokens, 'light'),
};
const components = {
  dark: resolveValue(tokens.components, tokens, 'dark'),
  light: resolveValue(tokens.components, tokens, 'light'),
};
const installer = {
  dark: resolveValue(tokens.installer, tokens, 'dark'),
  light: resolveValue(tokens.installer, tokens, 'light'),
};

const bundle = { meta: tokens.meta, shared, themes, components, installer };

const css = buildCss(tokens);
fs.writeFileSync(path.join(distDir, 'tokens.css'), css, 'utf8');

const ts = [
  '// AUTO-GENERATED from tokens.json by scripts/build.mjs. Do not edit by hand.',
  '// ECharts uses a Canvas renderer and cannot resolve CSS var() strings reliably;',
  '// pass literal values from `themes[theme]` / `components[theme]` to ECharts options.',
  '',
  "export type ThemeName = 'dark' | 'light';",
  `export const meta = ${JSON.stringify(bundle.meta, null, 2)} as const;`,
  `export const sharedTokens = ${JSON.stringify(shared, null, 2)} as const;`,
  `export const themes = ${JSON.stringify(themes, null, 2)} as const;`,
  `export const componentTokens = ${JSON.stringify(components, null, 2)} as const;`,
  `export const installerTokens = ${JSON.stringify(installer, null, 2)} as const;`,
  '',
  'export type ThemeTokens = (typeof themes)[ThemeName];',
  'export type ComponentTokens = (typeof componentTokens)[ThemeName];',
  'export type InstallerTokens = (typeof installerTokens)[ThemeName];',
  '',
  'export function getTokenBundle(theme: ThemeName) {',
  '  return { meta, sharedTokens, themeTokens: themes[theme], componentTokens: componentTokens[theme], installerTokens: installerTokens[theme] } as const;',
  '}',
  '',
].join('\n');
fs.writeFileSync(path.join(distDir, 'tokens.ts'), ts, 'utf8');

const js = [
  '/* AUTO-GENERATED from tokens.json. Offline-friendly UMD-lite global for static previews/tools. */',
  '(function (root) {',
  `  var bundle = ${JSON.stringify(bundle, null, 2)};`,
  '  root.VA_DESIGN_TOKENS = bundle;',
  '  if (typeof module !== "undefined" && module.exports) module.exports = bundle;',
  '})(typeof globalThis !== "undefined" ? globalThis : window);',
  '',
].join('\n');
fs.writeFileSync(path.join(distDir, 'tokens.js'), js, 'utf8');

// Keep the standalone preview folder self-contained so it works under file:// and static HTTP preview servers
// whose document root is limited to preview/ (parent ../packages paths are blocked by those servers).
const previewVendor = path.resolve(PKG_DIR, '..', '..', 'preview', 'vendor');
if (fs.existsSync(previewVendor)) {
  fs.writeFileSync(path.join(previewVendor, 'tokens.css'), css, 'utf8');
  fs.writeFileSync(path.join(previewVendor, 'tokens.js'), js, 'utf8');
  fs.copyFileSync(path.join(PKG_DIR, 'components.css'), path.join(previewVendor, 'components.css'));
}

const packageJsonPath = path.join(PKG_DIR, 'package.json');
const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
console.log(`Built design tokens v${packageJson.version}: tokens.css, tokens.ts, tokens.js`);
console.log(`CSS variables: ${(css.match(/--va-[a-z0-9-]+\s*:/g) || []).length} declarations`);
