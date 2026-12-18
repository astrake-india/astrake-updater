import crypto from 'node:crypto';
import type { PatchManifest } from './manifest';

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export function canonicalSortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalSortValue);
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(obj).sort()) {
      const v = obj[k];
      if (v !== undefined) sorted[k] = canonicalSortValue(v);
    }
    return sorted;
  }
  return value;
}

export function canonicalizeJson(value: unknown): string {
  return JSON.stringify(canonicalSortValue(value));
}

export function generateEd25519KeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const rawPublicKey = spkiDer.subarray(spkiDer.length - 32);
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  return {
    privateKey,
    publicKey,
    privateKeyPem,
    rawPublicKey,
    publicKeyHex: rawPublicKey.toString('hex').toLowerCase(),
    publicKeyBase64: rawPublicKey.toString('base64'),
  };
}

export function createEd25519PublicKeyFromHex(pubKeyHex: string): crypto.KeyObject {
  const cleanHex = pubKeyHex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanHex)) {
    throw new Error(`Invalid Ed25519 public key hex (expected 64 hex chars, got ${cleanHex.length})`);
  }
  const der = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(cleanHex, 'hex')]);
  return crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
}

export function buildCanonicalPatchSigningPayload(
  manifest: Omit<PatchManifest, 'signatureEd25519'>,
): string {
  const canonicalFiles = manifest.files.map((f) => ({
    relativePath: f.relativePath.replace(/\\/g, '/'),
    sha256: f.sha256.toLowerCase(),
    sizeBytes: f.sizeBytes,
  }));
  return canonicalizeJson({
    patchId: manifest.patchId,
    productCode: manifest.productCode,
    version: manifest.version,
    baseVersionMin: manifest.baseVersionMin,
    tier: manifest.tier,
    channel: manifest.channel,
    releasedAt: manifest.releasedAt,
    releaseNotes: manifest.releaseNotes,
    files: canonicalFiles,
    bundleSha256: manifest.bundleSha256.toLowerCase(),
  });
}

export function signPatchManifest(
  manifest: Omit<PatchManifest, 'signatureEd25519'>,
  privateKey: crypto.KeyObject,
): string {
  const payload = Buffer.from(buildCanonicalPatchSigningPayload(manifest), 'utf8');
  return crypto.sign(null, payload, privateKey).toString('base64');
}

export function verifyPatchManifest(manifest: PatchManifest, publicKeyHex: string): boolean {
  try {
    const clean = publicKeyHex.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(clean) || clean === '0'.repeat(64)) return false;
    const key = createEd25519PublicKeyFromHex(clean);
    const { signatureEd25519, ...unsigned } = manifest;
    const payload = Buffer.from(buildCanonicalPatchSigningPayload(unsigned), 'utf8');
    const sig = Buffer.from(signatureEd25519.trim(), 'base64');
    if (sig.length !== 64) return false;
    return crypto.verify(null, payload, key, sig);
  } catch {
    return false;
  }
}

export function signDetachedBytes(bytes: Uint8Array, privateKey: crypto.KeyObject): string {
  return crypto.sign(null, bytes, privateKey).toString('base64');
}

export function verifyDetachedBytes(
  bytes: Uint8Array,
  sigBase64: string,
  publicKeyHex: string,
): boolean {
  try {
    const clean = publicKeyHex.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(clean) || clean === '0'.repeat(64)) return false;
    const key = createEd25519PublicKeyFromHex(clean);
    const sig = Buffer.from(sigBase64.trim(), 'base64');
    if (sig.length !== 64) return false;
    return crypto.verify(null, bytes, key, sig);
  } catch {
    return false;
  }
}

export function signDomainDigest(
  domainPrefix: string,
  sha256Hex: string,
  privateKey: crypto.KeyObject,
): string {
  const prefix = domainPrefix.endsWith(':') ? domainPrefix : `${domainPrefix}:`;
  const digest = Buffer.from(sha256Hex, 'hex');
  if (digest.length !== 32) {
    throw new Error(`Expected 32-byte SHA-256 hex digest, got ${digest.length} bytes`);
  }
  const msg = Buffer.concat([Buffer.from(prefix, 'utf8'), digest]);
  return crypto.sign(null, msg, privateKey).toString('base64');
}

export function verifyDomainDigest(
  domainPrefix: string,
  sha256Hex: string,
  sigBase64: string,
  publicKeyHex: string,
): boolean {
  try {
    const clean = publicKeyHex.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(clean) || clean === '0'.repeat(64)) return false;
    const prefix = domainPrefix.endsWith(':') ? domainPrefix : `${domainPrefix}:`;
    const digest = Buffer.from(sha256Hex, 'hex');
    if (digest.length !== 32) return false;
    const msg = Buffer.concat([Buffer.from(prefix, 'utf8'), digest]);
    const key = createEd25519PublicKeyFromHex(clean);
    const sig = Buffer.from(sigBase64.trim(), 'base64');
    if (sig.length !== 64) return false;
    return crypto.verify(null, msg, key, sig);
  } catch {
    return false;
  }
}
