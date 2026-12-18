import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '..');
const version = (await readFile(join(ROOT, 'VERSION'), 'utf8')).trim();
if (!/^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(version)) {
  throw new Error(`Invalid VERSION: ${version}`);
}

for (const rel of [
  'package.json',
  'packages/updater/package.json',
  'packages/mcp/package.json',
  'apps/starter/package.json',
]) {
  const full = join(ROOT, rel);
  const json = JSON.parse(await readFile(full, 'utf8')) as Record<string, unknown>;
  json.version = version;
  await writeFile(full, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
  console.log(`  ✓ ${rel} -> ${version}`);
}

for (const rel of ['Cargo.toml', 'crates/astrake-tauri-updater/Cargo.toml']) {
  const full = join(ROOT, rel);
  let txt = await readFile(full, 'utf8');
  txt = txt.replace(/^version\s*=\s*"[^"]+"/m, `version = "${version}"`);
  await writeFile(full, txt, 'utf8');
  console.log(`  ✓ ${rel} -> ${version}`);
}

const mcpIndexPath = join(ROOT, 'packages', 'mcp', 'src', 'index.ts');
let mcpIndex = await readFile(mcpIndexPath, 'utf8');
mcpIndex = mcpIndex.replace(/export const UPDATER_MCP_VERSION = '[^']+';/, `export const UPDATER_MCP_VERSION = '${version}';`);
await writeFile(mcpIndexPath, mcpIndex, 'utf8');
console.log(`  ✓ UPDATER_MCP_VERSION -> ${version}`);
