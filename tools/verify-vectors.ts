import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  buildCanonicalPatchSigningPayload,
  generateEd25519KeyPair,
  signPatchManifest,
  verifyPatchManifest,
} from '../packages/updater/src/index';

const ROOT = resolve(import.meta.dir, '..');
const VECTORS_PATH = join(ROOT, 'fixtures', 'golden-vectors', 'vectors.json');

interface UpdaterGoldenVectors {
  version: number;
  patchManifest: {
    publicKeyHex: string;
    canonicalPayload: string;
    signedManifest: Record<string, unknown>;
  };
}

function generateVectors(): UpdaterGoldenVectors {
  const kp = generateEd25519KeyPair();
  const unsigned = {
    patchId: 'sample-0.1.0-golden',
    productCode: 'sample',
    version: '0.1.0',
    baseVersionMin: '0.1.0',
    tier: 'hot-patch' as const,
    channel: 'stable' as const,
    releasedAt: '2026-12-18T00:00:00.000Z',
    releaseNotes: 'Golden vector test',
    files: [
      {
        relativePath: 'ui/index.html',
        sha256: 'a'.repeat(64),
        sizeBytes: 128,
      },
    ],
    bundleSha256: 'b'.repeat(64),
  };
  const canonicalPayload = buildCanonicalPatchSigningPayload(unsigned);
  const signatureEd25519 = signPatchManifest(unsigned, kp.privateKey);
  const signedManifest = { ...unsigned, signatureEd25519 };

  return {
    version: 1,
    patchManifest: {
      publicKeyHex: kp.publicKeyHex,
      canonicalPayload,
      signedManifest,
    },
  };
}

function verifyVectors(): void {
  if (!existsSync(VECTORS_PATH)) {
    throw new Error(`Missing vectors at ${VECTORS_PATH}`);
  }
  const vec = JSON.parse(readFileSync(VECTORS_PATH, 'utf8')) as UpdaterGoldenVectors;
  const manifest = vec.patchManifest.signedManifest as any;
  const { signatureEd25519: _sig, ...unsigned } = manifest;
  const actualCanon = buildCanonicalPatchSigningPayload(unsigned);
  if (actualCanon !== vec.patchManifest.canonicalPayload) {
    throw new Error('Canonical patch payload golden vector mismatch');
  }
  if (!verifyPatchManifest(manifest, vec.patchManifest.publicKeyHex)) {
    throw new Error('Ed25519 patch manifest golden vector verification failed');
  }
  console.log('Verified updater golden vectors successfully.');
}

if (process.argv.includes('--write')) {
  mkdirSync(dirname(VECTORS_PATH), { recursive: true });
  writeFileSync(VECTORS_PATH, `${JSON.stringify(generateVectors(), null, 2)}\n`, 'utf8');
  console.log(`Generated updater golden vectors at ${VECTORS_PATH}`);
}
verifyVectors();
