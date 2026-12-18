import crypto from 'node:crypto';
import { verifyDetachedBytes, verifyDomainDigest } from './crypto';
import {
  DesktopChannelManifestSchema,
  FirmwareChannelManifestSchema,
  PatchChannelManifestSchema,
  type ProductUpdaterManifest,
  type UpdateChannel,
} from './manifest';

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

  return {
    ok: checks.length > 0 && checks.every((c) => c.ok),
    checks,
  };
}
