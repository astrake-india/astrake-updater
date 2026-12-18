import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  defineProductUpdaterManifest,
  type ArtifactKind,
  type ProductUpdaterManifest,
} from './manifest';

export interface ScaffoldUpdaterOptions {
  targetDir: string;
  productCode: string;
  displayName?: string;
  artifacts?: ArtifactKind[];
  force?: boolean;
}

export function buildDefaultUpdaterManifest(
  productCode: string,
  displayName?: string,
  artifacts: ArtifactKind[] = ['tauri-desktop', 'delta-patch'],
): ProductUpdaterManifest {
  const clean = productCode.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const upper = clean.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const name = displayName || `Astrake ${clean.charAt(0).toUpperCase() + clean.slice(1)}`;
  return defineProductUpdaterManifest({
    formatVersion: 1,
    productCode: clean,
    displayName: name,
    edgeBaseUrl: `https://updates.example.com/products/${clean}`,
    channels: ['stable', 'beta', 'hotfix'],
    artifacts,
    otaPublicKeyHex: '0'.repeat(64),
    patchExtension: `.${clean}-patch`,
    domainPrefix: `ASTRAKE-${upper}-OTA-V1:`,
  });
}

export function scaffoldUpdaterFiles(opts: ScaffoldUpdaterOptions) {
  const root = resolve(opts.targetDir);
  mkdirSync(root, { recursive: true });
  const manifest = buildDefaultUpdaterManifest(
    opts.productCode,
    opts.displayName,
    opts.artifacts,
  );
  const manifestPath = join(root, 'astrake.updater.json');
  const createdFiles: string[] = [];
  const skippedFiles: string[] = [];

  const writeIfAllowed = (filePath: string, content: string) => {
    if (existsSync(filePath) && !opts.force) {
      skippedFiles.push(filePath);
      return;
    }
    mkdirSync(join(filePath, '..'), { recursive: true });
    writeFileSync(filePath, content, 'utf8');
    createdFiles.push(filePath);
  };

  writeIfAllowed(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const otaTsPath = join(root, 'src', 'ota.ts');
  writeIfAllowed(
    otaTsPath,
    `import { OtaClient, defineProductUpdaterManifest } from '@astrake/updater';
import rawManifest from '../astrake.updater.json';

export const PRODUCT_UPDATER_MANIFEST = defineProductUpdaterManifest(rawManifest as any);

export function createOtaClient(dataDir: string, currentVersion: string) {
  return new OtaClient({
    manifest: PRODUCT_UPDATER_MANIFEST,
    dataDir,
    currentVersion,
  });
}
`,
  );

  return { createdFiles, skippedFiles, manifestPath, manifest };
}

export function loadUpdaterManifestFile(manifestPath: string): ProductUpdaterManifest {
  const abs = resolve(manifestPath);
  return defineProductUpdaterManifest(JSON.parse(readFileSync(abs, 'utf8')) as never);
}
