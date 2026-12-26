import crypto from 'node:crypto';
import type { z } from 'zod';
import { verifyDetachedBytes, verifyDomainDigest } from './crypto';
import {
  DesktopChannelManifestSchema,
  FirmwareChannelManifestSchema,
  MobileChannelManifestSchema,
  PatchChannelManifestSchema,
  PublicDownloadsCatalogSchema,
  ServerChannelManifestSchema,
  type ProductUpdaterManifest,
  type PublicDownloadsCatalog,
  type ServerChannelManifest,
  type ServerPlatformArtifact,
  type UpdateChannel,
} from './manifest';

export function verifyPublicDownloadsCatalog(
  rawBytes: Uint8Array | string,
  sigText: string,
  otaPublicKeyHex: string,
): PublicDownloadsCatalog {
  const bytes =
    typeof rawBytes === 'string'
      ? new Uint8Array(Buffer.from(rawBytes, 'utf8'))
      : rawBytes;
  const trimmedSig = sigText.trim();
  const sigBase64 = /^[0-9a-f]{128}$/i.test(trimmedSig)
    ? Buffer.from(trimmedSig, 'hex').toString('base64')
    : trimmedSig;

  if (!verifyDetachedBytes(bytes, sigBase64, otaPublicKeyHex)) {
    throw new Error(
      'OTA_SIGNATURE_INVALID: Detached Ed25519 signature verification failed for downloads.json',
    );
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch (err) {
    throw new Error(
      `Invalid downloads.json JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  return PublicDownloadsCatalogSchema.parse(parsedRaw);
}

export function verifyChannelManifestSignature<T>(params: {
  rawJson: Uint8Array | string;
  signatureBase64: string;
  publicKeyHex: string;
  schema: z.ZodType<T>;
  expectedProductCode?: string;
  expectedChannel?: UpdateChannel;
}): { ok: true; manifest: T } | { ok: false; error: string } {
  const bytes =
    typeof params.rawJson === 'string'
      ? new Uint8Array(Buffer.from(params.rawJson, 'utf8'))
      : params.rawJson;

  if (!verifyDetachedBytes(bytes, params.signatureBase64.trim(), params.publicKeyHex)) {
    return {
      ok: false,
      error: 'OTA_SIGNATURE_INVALID: Detached Ed25519 manifest signature verification failed',
    };
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch (err) {
    return {
      ok: false,
      error: `Invalid channel manifest JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const parsed = params.schema.safeParse(parsedRaw);
  if (!parsed.success) {
    return {
      ok: false,
      error: `Invalid channel manifest schema: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    };
  }

  const obj = parsed.data as Record<string, unknown>;
  if (
    params.expectedProductCode &&
    typeof obj.productCode === 'string' &&
    obj.productCode !== params.expectedProductCode
  ) {
    return {
      ok: false,
      error: `Channel manifest productCode "${obj.productCode}" does not match "${params.expectedProductCode}"`,
    };
  }
  if (
    params.expectedChannel &&
    typeof obj.channel === 'string' &&
    obj.channel !== params.expectedChannel
  ) {
    return {
      ok: false,
      error: `Channel manifest channel "${obj.channel}" does not match "${params.expectedChannel}"`,
    };
  }

  return { ok: true, manifest: parsed.data };
}

export interface CheckServerChannelUpdateParams {
  manifest: Pick<ProductUpdaterManifest, 'productCode' | 'edgeBaseUrl' | 'otaPublicKeyHex'>;
  channel: UpdateChannel;
  platform: string;
  currentVersion?: string;
  verifyArchiveSha256?: boolean;
  fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
  offline?: {
    manifestJson: Uint8Array | string;
    signatureBase64: string;
    archiveBytes?: Uint8Array;
  };
}

export interface ServerChannelUpdateCheckResult {
  ok: boolean;
  updateAvailable: boolean;
  manifest?: ServerChannelManifest;
  artifact?: ServerPlatformArtifact;
  archiveVerified?: boolean;
  archiveBytes?: Uint8Array;
  error?: string;
}

export async function checkServerChannelUpdate(
  params: CheckServerChannelUpdateParams,
): Promise<ServerChannelUpdateCheckResult> {
  const fetchFn = params.fetchFn ?? ((url, init) => fetch(url, init));
  const base = params.manifest.edgeBaseUrl.replace(/\/+$/, '');

  let rawJson: Uint8Array | string;
  let signatureBase64: string;

  if (params.offline) {
    rawJson = params.offline.manifestJson;
    signatureBase64 = params.offline.signatureBase64;
  } else {
    const manifestUrl = `${base}/channels/${params.channel}/server.json`;
    const sigUrl = `${manifestUrl}.sig`;
    const [res, sigRes] = await Promise.all([
      fetchFn(manifestUrl, { method: 'GET' }),
      fetchFn(sigUrl, { method: 'GET' }),
    ]);
    if (!res.ok) {
      return {
        ok: false,
        updateAvailable: false,
        error: `Failed fetching ${manifestUrl} (HTTP ${res.status})`,
      };
    }
    if (!sigRes.ok) {
      return {
        ok: false,
        updateAvailable: false,
        error: `Failed fetching detached signature ${sigUrl} (HTTP ${sigRes.status})`,
      };
    }
    rawJson = new Uint8Array(await res.arrayBuffer());
    signatureBase64 = (await sigRes.text()).trim();
  }

  const verified = verifyChannelManifestSignature({
    rawJson,
    signatureBase64,
    publicKeyHex: params.manifest.otaPublicKeyHex,
    schema: ServerChannelManifestSchema,
    expectedProductCode: params.manifest.productCode,
    expectedChannel: params.channel,
  });
  if (!verified.ok) {
    return {
      ok: false,
      updateAvailable: false,
      error: verified.error,
    };
  }

  const serverManifest = verified.manifest;
  const artifact = serverManifest.platforms[params.platform];
  if (!artifact) {
    return {
      ok: false,
      updateAvailable: false,
      manifest: serverManifest,
      error: `Platform "${params.platform}" not found in ${params.channel}/server.json`,
    };
  }

  const updateAvailable = !params.currentVersion || serverManifest.version !== params.currentVersion;

  const verifyBytes = (bytes: Uint8Array): ServerChannelUpdateCheckResult => {
    const actualSha = crypto.createHash('sha256').update(bytes).digest('hex');
    if (bytes.length !== artifact.size) {
      return {
        ok: false,
        updateAvailable: false,
        manifest: serverManifest,
        artifact,
        archiveVerified: false,
        error: `Server archive size mismatch (${bytes.length} !== ${artifact.size})`,
      };
    }
    if (actualSha !== artifact.sha256.toLowerCase()) {
      return {
        ok: false,
        updateAvailable: false,
        manifest: serverManifest,
        artifact,
        archiveVerified: false,
        error: `Server archive SHA-256 mismatch (${actualSha} !== ${artifact.sha256.toLowerCase()})`,
      };
    }
    return {
      ok: true,
      updateAvailable,
      manifest: serverManifest,
      artifact,
      archiveVerified: true,
      archiveBytes: bytes,
    };
  };

  if (params.offline?.archiveBytes) {
    return verifyBytes(params.offline.archiveBytes);
  }

  if (params.verifyArchiveSha256 && !params.offline) {
    const dlRes = await fetchFn(artifact.url, { method: 'GET' });
    if (!dlRes.ok) {
      return {
        ok: false,
        updateAvailable: false,
        manifest: serverManifest,
        artifact,
        archiveVerified: false,
        error: `Failed downloading server artifact ${artifact.url} (HTTP ${dlRes.status})`,
      };
    }
    const bytes = new Uint8Array(await dlRes.arrayBuffer());
    return verifyBytes(bytes);
  }

  return {
    ok: true,
    updateAvailable,
    manifest: serverManifest,
    artifact,
  };
}

export async function verifyLiveRelease(params: {
  manifest: ProductUpdaterManifest;
  channel: UpdateChannel;
  fullSha256?: boolean;
  fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
}): Promise<{
  ok: boolean;
  checks: Array<{ name: string; ok: boolean; detail: string }>;
}> {
  const fetchFn = params.fetchFn ?? ((url, init) => fetch(url, init));
  const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
  const base = params.manifest.edgeBaseUrl;

  const verifyArtifact = async (label: string, url: string, expectedSha?: string, expectedSize?: number) => {
    const res = await fetchFn(url, { method: params.fullSha256 ? 'GET' : 'HEAD' });
    if (!res.ok) {
      checks.push({ name: label, ok: false, detail: `HTTP ${res.status} for ${url}` });
      return;
    }
    const ranges = (res.headers.get('accept-ranges') || '').toLowerCase().includes('bytes');
    const immutable = (res.headers.get('cache-control') || '').toLowerCase().includes('immutable');
    if (params.fullSha256) {
      const bytes = Buffer.from(await res.arrayBuffer());
      const sha = crypto.createHash('sha256').update(bytes).digest('hex');
      const shaOk = expectedSha ? sha === expectedSha.toLowerCase() : true;
      const sizeOk = expectedSize !== undefined ? bytes.length === expectedSize : bytes.length > 0;
      checks.push({
        name: label,
        ok: shaOk && sizeOk && ranges && immutable,
        detail: `GET 200 size=${bytes.length} shaOk=${shaOk} ranges=${ranges} immutable=${immutable}`,
      });
    } else {
      const len = Number(res.headers.get('content-length') || '0');
      const sizeOk = expectedSize !== undefined ? len === expectedSize : len > 0;
      checks.push({
        name: label,
        ok: sizeOk && ranges && immutable,
        detail: `HEAD 200 size=${len} ranges=${ranges} immutable=${immutable}`,
      });
    }
  };

  if (params.manifest.artifacts.includes('tauri-desktop')) {
    const url = `${base}/channels/${params.channel}/desktop.json`;
    const res = await fetchFn(url, { method: 'GET' });
    if (res.ok) {
      const parsed = DesktopChannelManifestSchema.safeParse(await res.json());
      checks.push({
        name: `${params.channel}/desktop.json`,
        ok: parsed.success,
        detail: parsed.success ? `v${parsed.data.version}` : 'Invalid desktop.json schema',
      });
      if (parsed.success) {
        for (const [plat, p] of Object.entries(parsed.data.platforms)) {
          await verifyArtifact(`desktop/${plat}`, p.url);
        }
      }
    } else {
      checks.push({ name: `${params.channel}/desktop.json`, ok: false, detail: `HTTP ${res.status}` });
    }
  }

  if (
    params.manifest.artifacts.includes('delta-patch') ||
    params.manifest.artifacts.includes('model-pack')
  ) {
    const url = `${base}/channels/${params.channel}/patch.json`;
    const res = await fetchFn(url, { method: 'GET' });
    const sigRes = await fetchFn(`${url}.sig`, { method: 'GET' });
    if (res.ok && sigRes.ok) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      const sig = (await sigRes.text()).trim();
      const sigOk = verifyDetachedBytes(bytes, sig, params.manifest.otaPublicKeyHex);
      const parsed = PatchChannelManifestSchema.safeParse(
        JSON.parse(Buffer.from(bytes).toString('utf8')),
      );
      checks.push({
        name: `${params.channel}/patch.json`,
        ok: sigOk && parsed.success,
        detail: `sigOk=${sigOk} schemaOk=${parsed.success}`,
      });
      if (parsed.success && parsed.data.latest) {
        await verifyArtifact(
          'patch/latest',
          parsed.data.latest.url,
          undefined,
          parsed.data.latest.bundleSizeBytes,
        );
      }
    } else {
      checks.push({ name: `${params.channel}/patch.json`, ok: false, detail: `HTTP ${res.status}/${sigRes.status}` });
    }
  }

  if (params.manifest.artifacts.includes('firmware')) {
    const url = `${base}/channels/${params.channel}/firmware.json`;
    const res = await fetchFn(url, { method: 'GET' });
    const sigRes = await fetchFn(`${url}.sig`, { method: 'GET' });
    if (res.ok && sigRes.ok) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      const sig = (await sigRes.text()).trim();
      const sigOk = verifyDetachedBytes(bytes, sig, params.manifest.otaPublicKeyHex);
      const parsed = FirmwareChannelManifestSchema.safeParse(
        JSON.parse(Buffer.from(bytes).toString('utf8')),
      );
      let digestOk = true;
      if (parsed.success) {
        for (const rel of Object.values(parsed.data.models)) {
          if (
            !verifyDomainDigest(
              params.manifest.domainPrefix,
              rel.ota.sha256,
              rel.ota.ed25519Sig,
              params.manifest.otaPublicKeyHex,
            )
          ) {
            digestOk = false;
          }
          await verifyArtifact(`firmware/${rel.ota.filename}`, rel.ota.url, rel.ota.sha256, rel.ota.size);
        }
      }
      checks.push({
        name: `${params.channel}/firmware.json`,
        ok: sigOk && parsed.success && digestOk,
        detail: `sigOk=${sigOk} schemaOk=${parsed.success} digestOk=${digestOk}`,
      });
    } else {
      checks.push({ name: `${params.channel}/firmware.json`, ok: false, detail: `HTTP ${res.status}/${sigRes.status}` });
    }
  }

  if (params.manifest.artifacts.includes('server-installer')) {
    const url = `${base}/channels/${params.channel}/server.json`;
    const res = await fetchFn(url, { method: 'GET' });
    const sigRes = await fetchFn(`${url}.sig`, { method: 'GET' });
    if (res.ok && sigRes.ok) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      const sig = (await sigRes.text()).trim();
      const verified = verifyChannelManifestSignature({
        rawJson: bytes,
        signatureBase64: sig,
        publicKeyHex: params.manifest.otaPublicKeyHex,
        schema: ServerChannelManifestSchema,
        expectedProductCode: params.manifest.productCode,
        expectedChannel: params.channel,
      });
      checks.push({
        name: `${params.channel}/server.json`,
        ok: verified.ok,
        detail: verified.ok ? `v${verified.manifest.version}` : verified.error,
      });
      if (verified.ok) {
        for (const [plat, art] of Object.entries(verified.manifest.platforms)) {
          await verifyArtifact(`server/${plat}`, art.url, art.sha256, art.size);
        }
      }
    } else {
      checks.push({
        name: `${params.channel}/server.json`,
        ok: false,
        detail: `HTTP ${res.status}/${sigRes.status}`,
      });
    }
  }

  if (params.manifest.artifacts.includes('mobile-apk')) {
    const url = `${base}/channels/${params.channel}/mobile.json`;
    const res = await fetchFn(url, { method: 'GET' });
    const sigRes = await fetchFn(`${url}.sig`, { method: 'GET' });
    if (res.ok && sigRes.ok) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      const sig = (await sigRes.text()).trim();
      const verified = verifyChannelManifestSignature({
        rawJson: bytes,
        signatureBase64: sig,
        publicKeyHex: params.manifest.otaPublicKeyHex,
        schema: MobileChannelManifestSchema,
        expectedProductCode: params.manifest.productCode,
        expectedChannel: params.channel,
      });
      checks.push({
        name: `${params.channel}/mobile.json`,
        ok: verified.ok,
        detail: verified.ok
          ? `v${verified.manifest.version} (code ${verified.manifest.versionCode})`
          : verified.error,
      });
      if (verified.ok) {
        for (const [plat, art] of Object.entries(verified.manifest.platforms)) {
          if (art) {
            await verifyArtifact(`mobile/${plat}`, art.url, art.sha256, art.size);
          }
        }
      }
    } else {
      checks.push({
        name: `${params.channel}/mobile.json`,
        ok: false,
        detail: `HTTP ${res.status}/${sigRes.status}`,
      });
    }
  }

  return {
    ok: checks.length > 0 && checks.every((c) => c.ok),
    checks,
  };
}
