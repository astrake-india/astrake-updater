import { describe, expect, test } from 'bun:test';
import crypto from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ARTIFACT_KINDS,
  DEFAULT_EDGE_ORIGIN,
  MobileChannelManifestSchema,
  OtaClient,
  PUBLIC_DOWNLOAD_CATEGORIES,
  PUBLIC_DOWNLOAD_VISIBILITIES,
  PublicDownloadsCatalogSchema,
  ServerChannelManifestSchema,
  UPDATE_CHANNELS,
  checkServerChannelUpdate,
  defineProductUpdaterManifest,
  generateEd25519KeyPair,
  packPatchBundle,
  runUpdaterDoctor,
  scaffoldUpdaterFiles,
  signDetachedBytes,
  swapDirAtomic,
  unpackAndVerifyPatchBundle,
  verifyChannelManifestSignature,
  verifyLiveRelease,
  verifyPublicDownloadsCatalog,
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

  test('v0.3.0: dev channel, mobile-apk, server/mobile schemas, verifyChannelManifestSignature, and checkServerChannelUpdate', async () => {
    expect(DEFAULT_EDGE_ORIGIN).toBe('https://updates.example.com');
    expect(UPDATE_CHANNELS).toContain('dev');
    expect(ARTIFACT_KINDS).toContain('mobile-apk');

    const kp = generateEd25519KeyPair();
    const otherKp = generateEd25519KeyPair();
    const manifest = defineProductUpdaterManifest({
      productCode: 'sampleapp',
      displayName: 'Sample Suite',
      otaPublicKeyHex: kp.publicKeyHex,
      channels: ['dev', 'beta', 'stable'],
      artifacts: ['server-installer', 'mobile-apk'],
    });
    expect(manifest.channels).toEqual(['dev', 'beta', 'stable']);

    // Default manifest channels remain backwards-compatible
    const defaultManifest = defineProductUpdaterManifest({
      productCode: 'legacyapp',
      displayName: 'Legacy Suite',
      otaPublicKeyHex: kp.publicKeyHex,
    });
    expect(defaultManifest.channels).toEqual(['stable', 'beta', 'hotfix']);

    const serverBytes = Buffer.from('fake-server-tar-gz-archive-payload', 'utf8');
    const serverSha = crypto.createHash('sha256').update(serverBytes).digest('hex');
    const serverManifestObj = {
      productCode: 'sampleapp',
      channel: 'dev' as const,
      version: '0.5.0-dev.1',
      pubDate: '2026-12-22T00:00:00Z',
      notes: 'Server build',
      platforms: {
        'linux-x64': {
          filename: 'sampleapp-linux-x64.tar.gz',
          url: 'https://updates.example.com/products/sampleapp/releases/server/0.5.0-dev.1/sampleapp-linux-x64.tar.gz',
          sha256: serverSha,
          size: serverBytes.length,
          minRuntimeVersion: '1.4.0',
        },
      },
    };
    const serverJson = JSON.stringify(serverManifestObj);
    const serverSig = signDetachedBytes(Buffer.from(serverJson, 'utf8'), kp.privateKey);

    const apkBytes = Buffer.from('fake-android-apk-binary', 'utf8');
    const apkSha = crypto.createHash('sha256').update(apkBytes).digest('hex');
    const mobileManifestObj = {
      productCode: 'sampleapp',
      channel: 'dev' as const,
      version: '0.5.0-dev.1',
      versionCode: 50001,
      pubDate: '2026-12-22T00:00:00Z',
      notes: 'Android APK',
      platforms: {
        'android-apk': {
          filename: 'sampleapp-0.5.0.apk',
          url: 'https://updates.example.com/products/sampleapp/releases/mobile/0.5.0-dev.1/sampleapp-0.5.0.apk',
          sha256: apkSha,
          size: apkBytes.length,
          minOsVersion: '11',
        },
      },
    };
    const mobileJson = JSON.stringify(mobileManifestObj);
    const mobileSig = signDetachedBytes(Buffer.from(mobileJson, 'utf8'), kp.privateKey);

    // Schema checks: single-platform Android-only mobile manifest is valid; unknown platform rejected
    expect(MobileChannelManifestSchema.safeParse(mobileManifestObj).success).toBe(true);
    expect(
      MobileChannelManifestSchema.safeParse({
        ...mobileManifestObj,
        platforms: { 'windows-exe': mobileManifestObj.platforms['android-apk'] },
      }).success,
    ).toBe(false);

    // verifyChannelManifestSignature: valid, wrong key, wrong product, wrong channel
    const sigOk = verifyChannelManifestSignature({
      rawJson: serverJson,
      signatureBase64: serverSig,
      publicKeyHex: kp.publicKeyHex,
      schema: ServerChannelManifestSchema,
      expectedProductCode: 'sampleapp',
      expectedChannel: 'dev',
    });
    expect(sigOk.ok).toBe(true);

    const sigBadKey = verifyChannelManifestSignature({
      rawJson: serverJson,
      signatureBase64: serverSig,
      publicKeyHex: otherKp.publicKeyHex,
      schema: ServerChannelManifestSchema,
    });
    expect(sigBadKey.ok).toBe(false);

    const sigBadChannel = verifyChannelManifestSignature({
      rawJson: serverJson,
      signatureBase64: serverSig,
      publicKeyHex: kp.publicKeyHex,
      schema: ServerChannelManifestSchema,
      expectedChannel: 'stable',
    });
    expect(sigBadChannel.ok).toBe(false);

    // checkServerChannelUpdate: online with full SHA-256 verification
    const mockFetch = async (url: string) => {
      if (url.endsWith('/channels/dev/server.json')) return new Response(serverJson, { status: 200 });
      if (url.endsWith('/channels/dev/server.json.sig')) return new Response(serverSig, { status: 200 });
      if (url.endsWith('/channels/dev/mobile.json')) return new Response(mobileJson, { status: 200 });
      if (url.endsWith('/channels/dev/mobile.json.sig')) return new Response(mobileSig, { status: 200 });
      if (url.endsWith('.tar.gz')) {
        return new Response(new Uint8Array(serverBytes), {
          status: 200,
          headers: {
            'content-length': String(serverBytes.length),
            'accept-ranges': 'bytes',
            'cache-control': 'public, max-age=31536000, immutable',
          },
        });
      }
      if (url.endsWith('.apk')) {
        return new Response(new Uint8Array(apkBytes), {
          status: 200,
          headers: {
            'content-length': String(apkBytes.length),
            'accept-ranges': 'bytes',
            'cache-control': 'public, max-age=31536000, immutable',
          },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const onlineCheck = await checkServerChannelUpdate({
      manifest,
      channel: 'dev',
      platform: 'linux-x64',
      currentVersion: '0.4.0',
      verifyArchiveSha256: true,
      fetchFn: mockFetch,
    });
    expect(onlineCheck.ok).toBe(true);
    expect(onlineCheck.updateAvailable).toBe(true);
    expect(onlineCheck.archiveVerified).toBe(true);
    expect(onlineCheck.manifest?.version).toBe('0.5.0-dev.1');

    // Already on same version -> updateAvailable: false
    const sameVersion = await checkServerChannelUpdate({
      manifest,
      channel: 'dev',
      platform: 'linux-x64',
      currentVersion: '0.5.0-dev.1',
      fetchFn: mockFetch,
    });
    expect(sameVersion.ok).toBe(true);
    expect(sameVersion.updateAvailable).toBe(false);

    // Offline verification: valid archive passes, tampered archive fails
    const offlineOk = await checkServerChannelUpdate({
      manifest,
      channel: 'dev',
      platform: 'linux-x64',
      offline: {
        manifestJson: serverJson,
        signatureBase64: serverSig,
        archiveBytes: new Uint8Array(serverBytes),
      },
    });
    expect(offlineOk.ok).toBe(true);
    expect(offlineOk.archiveVerified).toBe(true);

    const offlineTampered = await checkServerChannelUpdate({
      manifest,
      channel: 'dev',
      platform: 'linux-x64',
      offline: {
        manifestJson: serverJson,
        signatureBase64: serverSig,
        archiveBytes: Buffer.from('tampered-server-tar-gz-archive-pay', 'utf8'),
      },
    });
    expect(offlineTampered.ok).toBe(false);
    expect(offlineTampered.archiveVerified).toBe(false);

    // verifyLiveRelease covers server-installer + mobile-apk on dev channel with full SHA-256
    const liveReport = await verifyLiveRelease({
      manifest,
      channel: 'dev',
      fullSha256: true,
      fetchFn: mockFetch,
    });
    expect(liveReport.ok).toBe(true);
    expect(liveReport.checks.some((c) => c.name === 'dev/server.json' && c.ok)).toBe(true);
    expect(liveReport.checks.some((c) => c.name === 'dev/mobile.json' && c.ok)).toBe(true);
    expect(liveReport.checks.some((c) => c.name === 'server/linux-x64' && c.ok)).toBe(true);
    expect(liveReport.checks.some((c) => c.name === 'mobile/android-apk' && c.ok)).toBe(true);
  });

  test('v0.4.0: PublicDownloadsCatalogSchema and verifyPublicDownloadsCatalog', () => {
    expect(ARTIFACT_KINDS).toContain('public-doc');
    expect(ARTIFACT_KINDS).toContain('public-installer');
    expect(PUBLIC_DOWNLOAD_CATEGORIES).toContain('guidebook');
    expect(PUBLIC_DOWNLOAD_CATEGORIES).toContain('quick-card');
    expect(PUBLIC_DOWNLOAD_VISIBILITIES).toEqual(['public', 'unlisted', 'archived', 'yanked']);

    const kp = generateEd25519KeyPair();
    const otherKp = generateEd25519KeyPair();
    const sha = 'a'.repeat(64);
    const catalog = {
      schemaVersion: 1 as const,
      publicSlug: 'sample',
      displayName: 'Sample Suite',
      generatedAt: '2026-12-26T00:00:00.000Z',
      latestVersion: '0.3.0',
      releases: [
        {
          version: '0.3.0',
          releasedAt: '2026-12-26T00:00:00.000Z',
          releaseNotes: 'Initial public release',
          status: 'latest' as const,
          items: [
            {
              id: 'item-1',
              category: 'guidebook' as const,
              title: 'System Integrator Handbook',
              description: 'Complete commissioning guide',
              platform: 'universal',
              filename: 'Sample-Handbook-v0.3.0.pdf',
              url: 'https://downloads.example.com/public/sample/files/0.3.0/Sample-Handbook-v0.3.0.pdf',
              sha256: sha,
              sizeBytes: 3318355,
              mimeType: 'application/pdf',
              viewUrl: 'https://downloads.example.com/public/sample/files/0.3.0/Sample-Handbook-v0.3.0.pdf?view=1',
              isDefault: true,
            },
          ],
        },
      ],
    };

    const raw = JSON.stringify(catalog, null, 2);
    const sigBase64 = signDetachedBytes(Buffer.from(raw, 'utf8'), kp.privateKey);
    const sigHex = Buffer.from(sigBase64, 'base64').toString('hex');

    const verifiedB64 = verifyPublicDownloadsCatalog(raw, sigBase64, kp.publicKeyHex);
    expect(verifiedB64.publicSlug).toBe('sample');
    expect(verifiedB64.releases[0]?.items[0]?.category).toBe('guidebook');

    const verifiedHex = verifyPublicDownloadsCatalog(Buffer.from(raw, 'utf8'), sigHex, kp.publicKeyHex);
    expect(verifiedHex.latestVersion).toBe('0.3.0');

    // Tampered payload rejected
    expect(() =>
      verifyPublicDownloadsCatalog(raw.replace('0.3.0', '9.9.9'), sigBase64, kp.publicKeyHex),
    ).toThrow('OTA_SIGNATURE_INVALID');

    // Wrong public key rejected
    expect(() => verifyPublicDownloadsCatalog(raw, sigBase64, otherKp.publicKeyHex)).toThrow(
      'OTA_SIGNATURE_INVALID',
    );

    // Invalid slug or sha256 rejected by schema
    expect(
      PublicDownloadsCatalogSchema.safeParse({ ...catalog, publicSlug: '../bad' }).success,
    ).toBe(false);
    expect(
      PublicDownloadsCatalogSchema.safeParse({
        ...catalog,
        releases: [
          {
            ...catalog.releases[0]!,
            items: [{ ...catalog.releases[0]!.items[0]!, sha256: 'not-a-hash' }],
          },
        ],
      }).success,
    ).toBe(false);
  });
});
