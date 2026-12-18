import crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { signPatchManifest, verifyPatchManifest } from './crypto';
import {
  PatchManifestSchema,
  type PatchFileEntry,
  type PatchManifest,
  type PatchTier,
  type UpdateChannel,
} from './manifest';

export const ASTRAKE_PATCH_MAGIC = 'ASTRAKE_PATCH_V1\n';

export interface PatchFileInput {
  relativePath: string;
  content: Buffer;
}

export interface UnpackedPatchBundle {
  manifest: PatchManifest;
  files: Array<{
    relativePath: string;
    sha256: string;
    sizeBytes: number;
    content: Buffer;
  }>;
}

export function sanitizeBundleRelativePath(relPath: string): string {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (
    !norm ||
    norm.includes('\0') ||
    norm.includes('..') ||
    norm.startsWith('/') ||
    /^[a-zA-Z]:/.test(norm)
  ) {
    throw new Error(`Unsafe relative path in patch bundle: "${relPath}"`);
  }
  return norm;
}

export function packPatchBundle(params: {
  patchId: string;
  productCode: string;
  version: string;
  baseVersionMin: string;
  tier: PatchTier;
  channel: UpdateChannel;
  releaseNotes?: string;
  files: PatchFileInput[];
  privateKey: crypto.KeyObject;
  releasedAt?: string;
}): {
  bundleBuffer: Buffer;
  manifest: PatchManifest;
  bundleSha256: string;
} {
  const sortedInputs = [...params.files].sort((a, b) =>
    a.relativePath.localeCompare(b.relativePath),
  );
  const manifestFiles: PatchFileEntry[] = [];
  const encodedFiles: Array<{
    relativePath: string;
    sha256: string;
    sizeBytes: number;
    contentBase64: string;
  }> = [];

  for (const f of sortedInputs) {
    const cleanRel = sanitizeBundleRelativePath(f.relativePath);
    const sha256 = crypto.createHash('sha256').update(f.content).digest('hex');
    manifestFiles.push({
      relativePath: cleanRel,
      sha256,
      sizeBytes: f.content.length,
    });
    encodedFiles.push({
      relativePath: cleanRel,
      sha256,
      sizeBytes: f.content.length,
      contentBase64: f.content.toString('base64'),
    });
  }

  const archiveJson = Buffer.from(JSON.stringify({ files: encodedFiles }), 'utf8');
  const compressedArchive = zlib.gzipSync(archiveJson, { level: 9 });
  const bundleSha256 = crypto.createHash('sha256').update(compressedArchive).digest('hex');

  const unsignedManifest: Omit<PatchManifest, 'signatureEd25519'> = {
    patchId: params.patchId,
    productCode: params.productCode,
    version: params.version,
    baseVersionMin: params.baseVersionMin,
    tier: params.tier,
    channel: params.channel,
    releasedAt: params.releasedAt || new Date().toISOString(),
    releaseNotes: params.releaseNotes || '',
    files: manifestFiles,
    bundleSha256,
  };

  const signatureEd25519 = signPatchManifest(unsignedManifest, params.privateKey);
  const manifest: PatchManifest = { ...unsignedManifest, signatureEd25519 };

  const headerBuf = Buffer.from(
    `${ASTRAKE_PATCH_MAGIC}${JSON.stringify(manifest)}\n`,
    'utf8',
  );
  const bundleBuffer = Buffer.concat([headerBuf, compressedArchive]);
  return { bundleBuffer, manifest, bundleSha256 };
}

export function unpackAndVerifyPatchBundle(
  bundleBuffer: Buffer,
  trustedPublicKeyHex: string,
  expectedProductCode?: string,
): UnpackedPatchBundle {
  const magicBytes = Buffer.from(ASTRAKE_PATCH_MAGIC, 'utf8');
  if (
    bundleBuffer.length < magicBytes.length + 10 ||
    !bundleBuffer.subarray(0, magicBytes.length).equals(magicBytes)
  ) {
    throw new Error('OTA_INVALID_MAGIC: Bundle is not an ASTRAKE_PATCH_V1 package.');
  }

  const afterMagic = bundleBuffer.subarray(magicBytes.length);
  const newlineIdx = afterMagic.indexOf(0x0a);
  if (newlineIdx <= 0) {
    throw new Error('OTA_MALFORMED_HEADER: Missing manifest newline terminator.');
  }

  const manifestJson = afterMagic.subarray(0, newlineIdx).toString('utf8');
  const compressedArchive = afterMagic.subarray(newlineIdx + 1);
  const parsed = PatchManifestSchema.safeParse(JSON.parse(manifestJson));
  if (!parsed.success) {
    throw new Error(
      `OTA_INVALID_MANIFEST: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
    );
  }
  const manifest = parsed.data;

  if (expectedProductCode && manifest.productCode !== expectedProductCode) {
    throw new Error(
      `OTA_PRODUCT_MISMATCH: Bundle productCode "${manifest.productCode}" !== "${expectedProductCode}".`,
    );
  }

  if (!verifyPatchManifest(manifest, trustedPublicKeyHex)) {
    throw new Error('OTA_SIGNATURE_INVALID: Patch bundle Ed25519 signature verification failed.');
  }

  const actualArchiveSha = crypto
    .createHash('sha256')
    .update(compressedArchive)
    .digest('hex');
  if (actualArchiveSha !== manifest.bundleSha256.toLowerCase()) {
    throw new Error('OTA_BUNDLE_CORRUPT: Compressed payload SHA-256 mismatch.');
  }

  const decompressed = zlib.gunzipSync(compressedArchive);
  const archive = JSON.parse(decompressed.toString('utf8')) as {
    files?: Array<{ relativePath: string; sha256: string; sizeBytes: number; contentBase64: string }>;
  };
  if (!Array.isArray(archive.files) || archive.files.length !== manifest.files.length) {
    throw new Error('OTA_ARCHIVE_MISMATCH: File count mismatch inside compressed archive.');
  }

  const files: UnpackedPatchBundle['files'] = [];
  for (let i = 0; i < manifest.files.length; i++) {
    const expected = manifest.files[i]!;
    const actual = archive.files[i]!;
    const cleanPath = sanitizeBundleRelativePath(actual.relativePath);
    if (cleanPath !== expected.relativePath) {
      throw new Error(`OTA_ARCHIVE_MISMATCH: File order/path mismatch at index ${i}.`);
    }
    const content = Buffer.from(actual.contentBase64, 'base64');
    const fileSha = crypto.createHash('sha256').update(content).digest('hex');
    if (content.length !== expected.sizeBytes || fileSha !== expected.sha256.toLowerCase()) {
      throw new Error(`OTA_FILE_CORRUPT: Digest/size mismatch for "${cleanPath}".`);
    }
    files.push({
      relativePath: cleanPath,
      sha256: fileSha,
      sizeBytes: content.length,
      content,
    });
  }

  return { manifest, files };
}

/**
 * Atomically swaps `stagedDir -> currentDir` while backing up `currentDir -> previousDir`.
 * Uses staging rename with automatic recovery of `previousDir -> currentDir` if swap fails,
 * eliminating partial `rmSync + cpSync` corruption windows.
 */
export function swapDirAtomic(params: {
  stagedDir: string;
  currentDir: string;
  previousDir: string;
  hasCurrent: boolean;
}): void {
  const { stagedDir, currentDir, previousDir, hasCurrent } = params;
  const parent = path.dirname(currentDir);
  const stagingSwapTmp = path.join(parent, `.swap-prev-${process.pid}-${Date.now()}`);

  fs.mkdirSync(parent, { recursive: true });
  fs.rmSync(stagingSwapTmp, { recursive: true, force: true });

  // Step 1: Move existing current -> temp backup (atomic rename)
  let movedCurrentToTmp = false;
  if (hasCurrent && fs.existsSync(currentDir)) {
    fs.renameSync(currentDir, stagingSwapTmp);
    movedCurrentToTmp = true;
  } else {
    fs.rmSync(currentDir, { recursive: true, force: true });
  }

  // Step 2: Move staged -> current (atomic rename)
  try {
    fs.renameSync(stagedDir, currentDir);
  } catch (err) {
    // Rollback temp -> current immediately on failure
    if (movedCurrentToTmp && fs.existsSync(stagingSwapTmp)) {
      fs.rmSync(currentDir, { recursive: true, force: true });
      fs.renameSync(stagingSwapTmp, currentDir);
    }
    throw err;
  }

  // Step 3: Commit temp backup -> previousDir
  if (movedCurrentToTmp && fs.existsSync(stagingSwapTmp)) {
    fs.rmSync(previousDir, { recursive: true, force: true });
    fs.renameSync(stagingSwapTmp, previousDir);
  }

  fs.mkdirSync(stagedDir, { recursive: true });
}
