#!/usr/bin/env bun
import crypto from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import {
  loadUpdaterManifestFile,
  packPatchBundle,
  runUpdaterDoctor,
  scaffoldUpdaterFiles,
  verifyLiveRelease,
  type ArtifactKind,
  type PatchTier,
  type UpdateChannel,
} from '../src/index';

function getArg(args: string[], flag: string): string | undefined {
  const eq = args.find((a) => a.startsWith(`${flag}=`));
  if (eq) return eq.slice(flag.length + 1);
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

function out(jsonMode: boolean, data: unknown, humanText: string): void {
  if (jsonMode) console.log(JSON.stringify(data, null, 2));
  else console.log(humanText);
}

function fail(jsonMode: boolean, message: string, code = 'CLI_ERROR'): never {
  if (jsonMode) console.error(JSON.stringify({ ok: false, error: message, code }, null, 2));
  else console.error(`Error [${code}]: ${message}`);
  process.exit(1);
}

function collectFilesRecursively(dir: string, base = dir): Array<{ relativePath: string; content: Buffer }> {
  const items: Array<{ relativePath: string; content: Buffer }> = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) items.push(...collectFilesRecursively(full, base));
    else if (ent.isFile()) {
      items.push({
        relativePath: relative(base, full).replace(/\\/g, '/'),
        content: readFileSync(full),
      });
    }
  }
  return items;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const jsonMode = hasFlag(args, '--json');

  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log(`astrake-updater — Multi-Product Pure-Static OTA Client CLI

Commands:
  init        --product <code> [--name <name>] [--artifacts a,b] [--dir <path>] [--force] [--json]
  pack-patch  [--manifest ./astrake.updater.json] --src <dir> --version <ver> --out <bundle> --private-key-pem <pem> [--tier <tier>] [--channel <ch>] [--json]
  verify      [--manifest ./astrake.updater.json] --channel <ch> [--full-sha256] [--json]
  doctor      [--dir <path>] [--manifest <path>] [--json]
`);
    process.exit(0);
  }

  switch (cmd) {
    case 'init': {
      const productCode = getArg(args, '--product');
      if (!productCode) fail(jsonMode, '--product <code> is required');
      const artifactsArg = getArg(args, '--artifacts');
      const artifacts = artifactsArg
        ? (artifactsArg.split(',').map((s) => s.trim()) as ArtifactKind[])
        : undefined;
      const res = scaffoldUpdaterFiles({
        targetDir: getArg(args, '--dir') || process.cwd(),
        productCode,
        displayName: getArg(args, '--name'),
        artifacts,
        force: hasFlag(args, '--force'),
      });
      out(
        jsonMode,
        { ok: true, ...res },
        `Initialized updater files for "${res.manifest.productCode}" at ${res.manifestPath}`,
      );
      break;
    }

    case 'pack-patch': {
      const manifestPath = resolve(getArg(args, '--manifest') || './astrake.updater.json');
      const manifest = loadUpdaterManifestFile(manifestPath);
      const srcDir = getArg(args, '--src');
      const version = getArg(args, '--version');
      const outFile = getArg(args, '--out');
      const pemPath = getArg(args, '--private-key-pem');
      const envPem = process.env.OTA_SIGNING_PRIVATE_KEY_PEM?.trim();
      if (!srcDir || !version || !outFile || (!pemPath && !envPem)) {
        fail(jsonMode, '--src, --version, --out, and --private-key-pem (or OTA_SIGNING_PRIVATE_KEY_PEM) are required');
      }
      const privateKey = crypto.createPrivateKey(pemPath ? readFileSync(resolve(pemPath), 'utf8') : envPem!);
      const tier = (getArg(args, '--tier') || 'hot-patch') as PatchTier;
      const channel = (getArg(args, '--channel') || 'beta') as UpdateChannel;
      const patchId = getArg(args, '--patch-id') || `${manifest.productCode}-${version}-${Date.now()}`;
      const files = collectFilesRecursively(resolve(srcDir));
      const packed = packPatchBundle({
        patchId,
        productCode: manifest.productCode,
        version,
        baseVersionMin: getArg(args, '--base-version-min') || '0.1.0',
        tier,
        channel,
        releaseNotes: getArg(args, '--notes') || '',
        files,
        privateKey,
      });
      const absOut = resolve(outFile);
      mkdirSync(dirname(absOut), { recursive: true });
      writeFileSync(absOut, packed.bundleBuffer);
      out(
        jsonMode,
        { ok: true, outFile: absOut, manifest: packed.manifest, bundleSha256: packed.bundleSha256 },
        `Packed ${packed.manifest.patchId} (${files.length} files, ${statSync(absOut).size} bytes) -> ${absOut}`,
      );
      break;
    }

    case 'verify': {
      const manifestPath = resolve(getArg(args, '--manifest') || './astrake.updater.json');
      const manifest = loadUpdaterManifestFile(manifestPath);
      const channel = (getArg(args, '--channel') || 'stable') as UpdateChannel;
      const report = await verifyLiveRelease({
        manifest,
        channel,
        fullSha256: hasFlag(args, '--full-sha256'),
      });
      out(
        jsonMode,
        report,
        report.checks.map((c) => `[${c.ok ? 'OK' : 'FAIL'}] ${c.name}: ${c.detail}`).join('\n'),
      );
      if (!report.ok) process.exit(1);
      break;
    }

    case 'doctor': {
      const report = runUpdaterDoctor({
        targetDir: getArg(args, '--dir') || process.cwd(),
        manifestPath: getArg(args, '--manifest'),
      });
      out(
        jsonMode,
        report,
        report.checks
          .map((c) => `[${c.ok ? 'OK' : c.severity.toUpperCase()}] ${c.id}: ${c.message}`)
          .join('\n'),
      );
      if (!report.ok) process.exit(1);
      break;
    }

    default:
      fail(jsonMode, `Unknown command "${cmd}"`, 'UNKNOWN_COMMAND');
  }
}

main().catch((err) => {
  const jsonMode = process.argv.includes('--json');
  fail(jsonMode, err instanceof Error ? err.message : String(err));
});
