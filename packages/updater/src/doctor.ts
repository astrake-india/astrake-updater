import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import {
  generateEd25519KeyPair,
  signDetachedBytes,
  verifyDetachedBytes,
} from './crypto';
import { ProductUpdaterManifestSchema, type ProductUpdaterManifest } from './manifest';

export interface UpdaterDoctorCheck {
  id: string;
  ok: boolean;
  severity: 'error' | 'warn' | 'info';
  message: string;
}

export interface UpdaterDoctorReport {
  ok: boolean;
  targetDir: string;
  manifestPath: string | null;
  productCode: string | null;
  checks: UpdaterDoctorCheck[];
}

const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'target', '.turbo']);

function scanSecretLeaks(rootDir: string): string[] {
  const hits: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 5) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (
          lower.endsWith('.key.enc') ||
          lower.endsWith('.pem') ||
          lower.endsWith('.p12') ||
          lower.endsWith('.pfx') ||
          lower.includes('-ota-passphrase')
        ) {
          const rel = relative(rootDir, full).replace(/\\/g, '/');
          if (!rel.includes('/test/') && !rel.startsWith('test/') && !rel.includes('fixtures/')) {
            hits.push(rel);
          }
        }
      }
    }
  };
  walk(rootDir, 0);
  return hits;
}

function findTauriConfigs(rootDir: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 5) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (entry.isFile() && entry.name === 'tauri.conf.json') found.push(full);
    }
  };
  walk(rootDir, 0);
  return found;
}

export function runUpdaterDoctor(options: {
  targetDir?: string;
  manifestPath?: string;
} = {}): UpdaterDoctorReport {
  const targetDir = resolve(options.targetDir || process.cwd());
  const candidateManifest = options.manifestPath
    ? resolve(options.manifestPath)
    : join(targetDir, 'astrake.updater.json');

  const checks: UpdaterDoctorCheck[] = [];
  let manifest: ProductUpdaterManifest | null = null;

  if (!existsSync(candidateManifest)) {
    checks.push({
      id: 'manifest.exists',
      ok: false,
      severity: 'error',
      message: `Missing astrake.updater.json at ${candidateManifest}`,
    });
  } else {
    try {
      const raw = JSON.parse(readFileSync(candidateManifest, 'utf8')) as unknown;
      const res = ProductUpdaterManifestSchema.safeParse(raw);
      if (!res.success) {
        checks.push({
          id: 'manifest.schema',
          ok: false,
          severity: 'error',
          message: `Invalid astrake.updater.json: ${res.error.issues.map((i) => i.message).join('; ')}`,
        });
      } else {
        manifest = {
          ...res.data,
          edgeBaseUrl: (
            res.data.edgeBaseUrl || `https://updates.example.com/products/${res.data.productCode}`
          ).replace(/\/+$/, ''),
          patchExtension: res.data.patchExtension || `.${res.data.productCode}-patch`,
          domainPrefix: res.data.domainPrefix || `ASTRAKE-${res.data.productCode.toUpperCase()}-OTA-V1:`,
        };
        checks.push({
          id: 'manifest.schema',
          ok: true,
          severity: 'info',
          message: `Valid ProductUpdaterManifest for "${manifest.productCode}"`,
        });
        const zeroKey = manifest.otaPublicKeyHex === '0'.repeat(64);
        checks.push({
          id: 'manifest.ota_pubkey_initialized',
          ok: !zeroKey,
          severity: zeroKey ? 'warn' : 'info',
          message: zeroKey
            ? 'otaPublicKeyHex is all zeros (pin your production Ed25519 OTA public key before release)'
            : `Ed25519 otaPublicKeyHex pinned (${manifest.otaPublicKeyHex.slice(0, 12)}...)`,
        });
      }
    } catch (err) {
      checks.push({
        id: 'manifest.parse',
        ok: false,
        severity: 'error',
        message: `Failed parsing manifest: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  if (manifest && manifest.artifacts.includes('tauri-desktop')) {
    const tauriConfigs = findTauriConfigs(targetDir);
    if (tauriConfigs.length > 0) {
      for (const cfgPath of tauriConfigs) {
        try {
          const cfg = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
            bundle?: { createUpdaterArtifacts?: boolean };
            plugins?: { updater?: { endpoints?: string[]; pubkey?: string } };
          };
          const endpoints = cfg.plugins?.updater?.endpoints || [];
          const expectedPrefix = `${manifest.edgeBaseUrl}/channels/`;
          const endpointOk = endpoints.some((e) => e.startsWith(expectedPrefix));
          const artifactsOk = cfg.bundle?.createUpdaterArtifacts === true;
          checks.push({
            id: `tauri.updater_config:${relative(targetDir, cfgPath)}`,
            ok: endpointOk && artifactsOk,
            severity: endpointOk && artifactsOk ? 'info' : 'error',
            message:
              endpointOk && artifactsOk
                ? 'tauri.conf.json updater endpoint & createUpdaterArtifacts=true verified'
                : `tauri.conf.json missing createUpdaterArtifacts=true or endpoint under ${expectedPrefix}`,
          });
        } catch {
          checks.push({
            id: `tauri.parse:${relative(targetDir, cfgPath)}`,
            ok: false,
            severity: 'error',
            message: `Invalid JSON in ${cfgPath}`,
          });
        }
      }
    }
  }

  const kp = generateEd25519KeyPair();
  const sample = Buffer.from('{"check":"astrake-updater"}', 'utf8');
  const sig = signDetachedBytes(sample, kp.privateKey);
  const sigOk = verifyDetachedBytes(sample, sig, kp.publicKeyHex);
  checks.push({
    id: 'crypto.self_test',
    ok: sigOk,
    severity: sigOk ? 'info' : 'error',
    message: sigOk ? 'Ed25519 detached signature self-test passed' : 'Crypto self-test failed',
  });

  const leaked = scanSecretLeaks(targetDir);
  checks.push({
    id: 'security.no_secrets_in_repo',
    ok: leaked.length === 0,
    severity: leaked.length === 0 ? 'info' : 'error',
    message:
      leaked.length === 0
        ? 'No private OTA keys or passphrases found inside repository'
        : `Forbidden secret artifacts detected: ${leaked.join(', ')}`,
  });

  const ok = checks.every((c) => c.ok || c.severity !== 'error');
  return {
    ok,
    targetDir,
    manifestPath: existsSync(candidateManifest) ? candidateManifest : null,
    productCode: manifest?.productCode ?? null,
    checks,
  };
}
