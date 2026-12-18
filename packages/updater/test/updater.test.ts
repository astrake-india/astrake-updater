import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  OtaClient,
  defineProductUpdaterManifest,
  generateEd25519KeyPair,
  packPatchBundle,
  runUpdaterDoctor,
  scaffoldUpdaterFiles,
  signDetachedBytes,
  swapDirAtomic,
  unpackAndVerifyPatchBundle,
  verifyLiveRelease,
} from '../src/index';

describe('@astrake/updater', () => {
  test('defineProductUpdaterManifest normalizes defaults', () => {
    const kp = generateEd25519KeyPair();
    const m = defineProductUpdaterManifest({
      productCode: 'SampleApp',
      displayName: 'Sample Suite',
      otaPublicKeyHex: kp.publicKeyHex.toUpperCase(),
      artifacts: ['tauri-desktop', 'delta-patch'],
    });
    expect(m.productCode).toBe('sampleapp');
    expect(m.edgeBaseUrl).toBe('https://updates.example.com/products/sampleapp');
    expect(m.patchExtension).toBe('.sampleapp-patch');
    expect(m.domainPrefix).toBe('ASTRAKE-SAMPLEAPP-OTA-V1:');
  });

  test('ASTRAKE_PATCH_V1 pack, verify, tamper rejection, and swapDirAtomic', () => {
    const kp = generateEd25519KeyPair();
    const packed = packPatchBundle({
      patchId: 'sample-0.2.0-hot1',
      productCode: 'sample',
      version: '0.2.0',
      baseVersionMin: '0.1.0',
      tier: 'hot-patch',
      channel: 'stable',
      releaseNotes: 'Hotfix release',
      files: [{ relativePath: 'ui/index.html', content: Buffer.from('<h1>v0.2.0</h1>', 'utf8') }],
      privateKey: kp.privateKey,
    });

    const unpacked = unpackAndVerifyPatchBundle(packed.bundleBuffer, kp.publicKeyHex, 'sample');
    expect(unpacked.manifest.patchId).toBe('sample-0.2.0-hot1');
    expect(unpacked.files[0]?.content.toString('utf8')).toBe('<h1>v0.2.0</h1>');

    const otherKp = generateEd25519KeyPair();
    expect(() =>
      unpackAndVerifyPatchBundle(packed.bundleBuffer, otherKp.publicKeyHex, 'sample'),
    ).toThrow('OTA_SIGNATURE_INVALID');

    const root = mkdtempSync(join(tmpdir(), 'astrake-swap-'));
    try {
      const stagedDir = join(root, 'staged');
      const currentDir = join(root, 'current');
      const previousDir = join(root, 'previous');
      mkdirSync(stagedDir, { recursive: true });
      mkdirSync(currentDir, { recursive: true });
      writeFileSync(join(currentDir, 'ver.txt'), 'v1');
      writeFileSync(join(stagedDir, 'ver.txt'), 'v2');

      swapDirAtomic({ stagedDir, currentDir, previousDir, hasCurrent: true });
      expect(readFileSync(join(currentDir, 'ver.txt'), 'utf8')).toBe('v2');
      expect(readFileSync(join(previousDir, 'ver.txt'), 'utf8')).toBe('v1');
      expect(existsSync(stagedDir)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('OtaClient polls static channel with detached .sig, applies atomically, and rolls back', async () => {
    const kp = generateEd25519KeyPair();
    const manifest = defineProductUpdaterManifest({
      productCode: 'sample',
      displayName: 'Sample Suite',
      edgeBaseUrl: 'https://updates.example.com/products/sample',
      otaPublicKeyHex: kp.publicKeyHex,
      artifacts: ['delta-patch'],
    });

    const packed = packPatchBundle({
      patchId: 'sample-0.2.0',
      productCode: 'sample',
      version: '0.2.0',
      baseVersionMin: '0.1.0',
      tier: 'component-delta',
      channel: 'stable',
      files: [{ relativePath: 'api/config.json', content: Buffer.from('{"v":2}', 'utf8') }],
      privateKey: kp.privateKey,
    });

    const catalogJson = JSON.stringify({
      schemaVersion: 1,
      productCode: 'sample',
      channel: 'stable',
      publishedAt: '2026-12-18T00:00:00Z',
      latest: {
        manifest: packed.manifest,
        url: 'https://updates.example.com/products/sample/releases/patches/0.2.0/bundle.sample-patch',
        bundleSizeBytes: packed.bundleBuffer.length,
      },
      packs: {},
    });
    const catalogSig = signDetachedBytes(Buffer.from(catalogJson, 'utf8'), kp.privateKey);

    const dataDir = mkdtempSync(join(tmpdir(), 'astrake-ota-client-'));
    try {
      let etagChecks = 0;
      const client = new OtaClient({
        manifest,
        dataDir,
        currentVersion: '0.1.0',
        fetchFn: async (url, init) => {
          const u = String(url);
          if (u.endsWith('/channels/stable/patch.json')) {
            etagChecks++;
            const inm = (init?.headers as Record<string, string> | undefined)?.['If-None-Match'];
            if (inm === '"v2"') return new Response(null, { status: 304 });
            return new Response(catalogJson, { status: 200, headers: { ETag: '"v2"' } });
          }
          if (u.endsWith('/channels/stable/patch.json.sig')) {
            return new Response(catalogSig, { status: 200 });
          }
          if (u.endsWith('/bundle.sample-patch')) {
            return new Response(new Uint8Array(packed.bundleBuffer), { status: 200 });
          }
          return new Response('Not found', { status: 404 });
        },
      });

      const res1 = await client.checkForUpdates();
      expect(res1.updateStaged).toBe(true);
      expect(res1.status.stagedUpdate?.patchId).toBe('sample-0.2.0');

      const res304 = await client.checkForUpdates();
      expect(res304.notModified).toBe(true);
      expect(etagChecks).toBe(2);

      const applied = await client.applyStagedUpdate();
      expect(applied.applied.patchId).toBe('sample-0.2.0');
      expect(readFileSync(join(client.getCurrentOverlayDir(), 'api/config.json'), 'utf8')).toBe(
        '{"v":2}',
      );

      const rolled = await client.rollback();
      expect(rolled.rolledBackTo).toBe('factory-v0.1.0');
      expect(existsSync(join(client.getCurrentOverlayDir(), 'api/config.json'))).toBe(false);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test('verifyLiveRelease, scaffoldUpdaterFiles, and doctor validation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'astrake-upd-doc-'));
    try {
      const repoDir = join(dir, 'product');
      const kp = generateEd25519KeyPair();

      const scaffold = scaffoldUpdaterFiles({
        targetDir: repoDir,
        productCode: 'sampleapp',
        displayName: 'Sample Suite',
        artifacts: ['tauri-desktop', 'firmware'],
      });
      const m = JSON.parse(readFileSync(scaffold.manifestPath, 'utf8'));
      m.otaPublicKeyHex = kp.publicKeyHex;
      writeFileSync(scaffold.manifestPath, JSON.stringify(m, null, 2));

      mkdirSync(join(repoDir, 'src-tauri'), { recursive: true });
      writeFileSync(
        join(repoDir, 'src-tauri/tauri.conf.json'),
        JSON.stringify({
          bundle: { createUpdaterArtifacts: true },
          plugins: {
            updater: {
              endpoints: ['https://updates.example.com/products/sampleapp/channels/stable/desktop.json'],
            },
          },
        }),
      );

      const doctor = runUpdaterDoctor({ targetDir: repoDir });
      expect(doctor.ok).toBe(true);

      const report = await verifyLiveRelease({
        manifest: defineProductUpdaterManifest(m),
        channel: 'stable',
        fetchFn: async (url) => {
          const u = String(url);
          if (u.endsWith('/desktop.json')) {
            return new Response(
              JSON.stringify({
                version: '0.2.0',
                notes: 'ok',
                pub_date: '2026-12-18T00:00:00Z',
                platforms: {
                  'linux-x86_64': {
                    signature: 'sig',
                    url: 'https://updates.example.com/products/sampleapp/releases/desktop/0.2.0/app.AppImage',
                  },
                },
              }),
              { status: 200 },
            );
          }
          if (u.endsWith('/firmware.json')) {
            const payload = JSON.stringify({
              schemaVersion: 1,
              productCode: 'sampleapp',
              channel: 'stable',
              publishedAt: '2026-12-18T00:00:00Z',
              models: {},
            });
            return new Response(payload, { status: 200 });
          }
          if (u.endsWith('/firmware.json.sig')) {
            const payload = JSON.stringify({
              schemaVersion: 1,
              productCode: 'sampleapp',
              channel: 'stable',
              publishedAt: '2026-12-18T00:00:00Z',
              models: {},
            });
            return new Response(signDetachedBytes(Buffer.from(payload, 'utf8'), kp.privateKey), {
              status: 200,
            });
          }
          return new Response(null, {
            status: 200,
            headers: {
              'content-length': '128',
              'accept-ranges': 'bytes',
              'cache-control': 'public, max-age=31536000, immutable',
            },
          });
        },
      });
      expect(report.ok).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
