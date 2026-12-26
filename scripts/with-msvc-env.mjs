import { spawnTool } from './msvc-env.mjs';

const [tool, ...args] = process.argv.slice(2);
if (!tool) {
  console.error('Usage: node scripts/with-msvc-env.mjs <cargo|pnpm|tauri|rustc> [args...]');
  process.exit(2);
}
process.exit(spawnTool(tool, args));
