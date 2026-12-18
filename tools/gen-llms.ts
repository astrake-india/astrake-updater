import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as updaterExports from '../packages/updater/src/index';

const ROOT = resolve(import.meta.dir, '..');
const version = readFileSync(join(ROOT, 'VERSION'), 'utf8').trim();
const checkOnly = process.argv.includes('--check');

function extractExportNames(): string[] {
  return Object.keys(updaterExports).sort();
}

function buildLlmsTxt(exportsList: string[]): string {
  return `# @astrake/updater & astrake-tauri-updater (v${version})

> Multi-product pure-static OTA & software update client SDK, ASTRAKE_PATCH_V1 delta/model packs with atomic directory swap, Tauri v2 Recovery Points (max 3), and AI agent development tooling.

## Packages & Crates
- npm: \`@astrake/updater\` (CLI: \`astrake-updater\`)
- npm (dev MCP): \`@astrake/updater-mcp\` (binary: \`astrake-updater-mcp\`)
- crates.io: \`astrake-tauri-updater\`

## Verified TypeScript Exports (\`${exportsList.length}\`)
${exportsList.map((e) => `- \`${e}\``).join('\n')}

## CLI Commands (\`astrake-updater\`)
- \`astrake-updater init --product <code> [--artifacts tauri-desktop,delta-patch] [--json]\`
- \`astrake-updater pack-patch [--manifest ./astrake.updater.json] --src <dir> --version <ver> --out <bundle> --private-key-pem <pem> [--json]\`
- \`astrake-updater verify [--manifest ./astrake.updater.json] --channel <ch> [--full-sha256] [--json]\`
- \`astrake-updater doctor [--dir <path>] [--manifest <path>] [--json]\`
`;
}

function buildLlmsFullTxt(exportsList: string[]): string {
  const updaterSchema = readFileSync(
    join(ROOT, 'packages/updater/schemas/product-updater.schema.json'),
    'utf8',
  ).trim();
  const channelSchema = readFileSync(
    join(ROOT, 'packages/updater/schemas/channel-manifest.schema.json'),
    'utf8',
  ).trim();
  const patchSchema = readFileSync(
    join(ROOT, 'packages/updater/schemas/patch-manifest.schema.json'),
    'utf8',
  ).trim();
  const rustLib = readFileSync(
    join(ROOT, 'crates/astrake-tauri-updater/src/lib.rs'),
    'utf8',
  ).trim();

  return `# @astrake/updater — Complete Verified Contract (v${version})

## 1. Exported TypeScript Symbols (\`@astrake/updater\`)
\`\`\`json
${JSON.stringify(exportsList, null, 2)}
\`\`\`

## 2. Canonical Integration Example (TypeScript / Bun)
\`\`\`ts
import { OtaClient, defineProductUpdaterManifest } from '@astrake/updater';
import rawManifest from './astrake.updater.json';

export const UPDATER_MANIFEST = defineProductUpdaterManifest(rawManifest as any);

export function createOtaClient(dataDir: string, currentVersion: string) {
  return new OtaClient({
    manifest: UPDATER_MANIFEST,
    dataDir,
    currentVersion,
  });
}
\`\`\`

## 3. Canonical Integration Example (Rust \`astrake-tauri-updater\`)
\`\`\`rust
use astrake_tauri_updater::{RecoveryPointConfig, SafeUpdateHooks, SafeUpdateOrchestrator};

struct MyHooks;
impl SafeUpdateHooks for MyHooks {
    fn preflight_check(&self) -> Result<(), String> { Ok(()) }
    fn backup_database(&self) -> Result<(), String> { Ok(()) }
    fn stop_sidecars(&self) -> Result<(), String> { Ok(()) }
}

pub fn prepare(app_data_dir: &std::path::Path, cur: &str, next: &str) {
    let cfg = RecoveryPointConfig::new(app_data_dir).with_max_points(3);
    let orch = SafeUpdateOrchestrator::new(cfg);
    let _rp = orch.prepare_safe_upgrade(&MyHooks, cur, next);
}
\`\`\`

## 4. Rust Public Exports (\`crates/astrake-tauri-updater/src/lib.rs\`)
\`\`\`rust
${rustLib}
\`\`\`

## 5. JSON Schemas
### \`product-updater.schema.json\`
\`\`\`json
${updaterSchema}
\`\`\`
### \`channel-manifest.schema.json\`
\`\`\`json
${channelSchema}
\`\`\`
### \`patch-manifest.schema.json\`
\`\`\`json
${patchSchema}
\`\`\`
`;
}

function syncOrCheck(filePath: string, expected: string): boolean {
  const normalized = `${expected.replace(/\r\n/g, '\n').trimEnd()}\n`;
  if (checkOnly) {
    if (!existsSync(filePath)) return false;
    return readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n') === normalized;
  }
  writeFileSync(filePath, normalized, 'utf8');
  return true;
}

const exportsList = extractExportNames();
const ok1 = syncOrCheck(join(ROOT, 'llms.txt'), buildLlmsTxt(exportsList));
const ok2 = syncOrCheck(join(ROOT, 'llms-full.txt'), buildLlmsFullTxt(exportsList));

if (checkOnly) {
  if (!ok1 || !ok2) {
    console.error('Drift detected in llms.txt or llms-full.txt. Run: bun run gen-llms');
    process.exit(1);
  }
  console.log('llms.txt and llms-full.txt match source contracts.');
} else {
  console.log('Generated llms.txt and llms-full.txt.');
}
