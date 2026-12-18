import crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { verifyDetachedBytes, verifyPatchManifest } from './crypto';
import {
  PatchChannelManifestSchema,
  PatchManifestSchema,
  type PatchManifest,
  type ProductUpdaterManifest,
  type UpdateChannel,
} from './manifest';
import {
  sanitizeBundleRelativePath,
  swapDirAtomic,
  unpackAndVerifyPatchBundle,
} from './patch-engine';

export interface OtaClientOptions {
  manifest: ProductUpdaterManifest;
  dataDir: string;
  currentVersion: string;
  channel?: UpdateChannel;
  edgeBaseUrlOverride?: string;
  fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
  onApplied?: (applied: PatchManifest) => Promise<void> | void;
}

export interface OtaStatus {
  productCode: string;
  currentVersion: string;
  activePatchId: string | null;
  activeTier: string;
  previousPatchId: string | null;
  rollbackAvailable: boolean;
  edgeBaseUrl: string;
  channel: UpdateChannel;
  lastCheckedAt: string | null;
  lastCheckError: string | null;
  stagedUpdate: PatchManifest | null;
  publicKeyHex: string;
}

export class OtaClient {
  public readonly manifest: ProductUpdaterManifest;
  private readonly updatesDir: string;
  private readonly stagedDir: string;
  private readonly currentDir: string;
  private readonly previousDir: string;
  private readonly pendingHealthFile: string;
  private readonly currentAppVersion: string;
  private readonly onApplied?: (applied: PatchManifest) => Promise<void> | void;

  private edgeBaseUrl: string;
  private channel: UpdateChannel;
  private fetchFn: (url: string, init?: RequestInit) => Promise<Response>;
  private lastEtag: string | null = null;
  private lastCheckedAt: string | null = null;
  private lastCheckError: string | null = null;

  constructor(options: OtaClientOptions) {
    this.manifest = options.manifest;
    this.currentAppVersion = options.currentVersion;
    this.edgeBaseUrl = (options.edgeBaseUrlOverride || options.manifest.edgeBaseUrl).replace(
      /\/+$/,
      '',
    );
    this.channel = options.channel || 'stable';
    this.fetchFn = options.fetchFn ?? ((url, init) => fetch(url, init));
    this.onApplied = options.onApplied;

    this.updatesDir = path.join(options.dataDir, 'updates');
    this.stagedDir = path.join(this.updatesDir, 'staged');
    this.currentDir = path.join(this.updatesDir, 'current');
    this.previousDir = path.join(this.updatesDir, 'previous');
    this.pendingHealthFile = path.join(this.updatesDir, 'pending-health-verification.json');

    for (const d of [this.updatesDir, this.stagedDir, this.currentDir, this.previousDir]) {
      fs.mkdirSync(d, { recursive: true });
    }
  }

  public setChannel(channel: UpdateChannel): void {
    this.channel = channel;
    this.lastEtag = null;
  }

  public setEdgeBaseUrl(url: string): void {
    this.edgeBaseUrl = url.trim().replace(/\/+$/, '');
    this.lastEtag = null;
  }

  public getCurrentOverlayDir(): string {
    return this.currentDir;
  }

  private readManifestInDir(dir: string): PatchManifest | null {
    const manifestPath = path.join(dir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) return null;
    try {
      const raw = fs.readFileSync(manifestPath, 'utf8');
      const parsed = PatchManifestSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return null;
      if (!verifyPatchManifest(parsed.data, this.manifest.otaPublicKeyHex)) return null;
      return parsed.data;
    } catch {
      return null;
    }
  }

  public getStatus(): OtaStatus {
    const current = this.readManifestInDir(this.currentDir);
    const previous = this.readManifestInDir(this.previousDir);
    const staged = this.readManifestInDir(this.stagedDir);
    return {
      productCode: this.manifest.productCode,
      currentVersion: current?.version ?? this.currentAppVersion,
      activePatchId: current?.patchId ?? null,
      activeTier: current?.tier ?? 'factory',
      previousPatchId: previous?.patchId ?? null,
      rollbackAvailable: Boolean(previous || current),
      edgeBaseUrl: this.edgeBaseUrl,
      channel: this.channel,
      lastCheckedAt: this.lastCheckedAt,
      lastCheckError: this.lastCheckError,
      stagedUpdate: staged,
      publicKeyHex: this.manifest.otaPublicKeyHex,
    };
  }

  public async checkForUpdates(packName?: string): Promise<{
    updateStaged: boolean;
    notModified?: boolean;
    status: OtaStatus;
  }> {
    this.lastCheckedAt = new Date().toISOString();
    this.lastCheckError = null;

    try {
      const channelUrl = `${this.edgeBaseUrl}/channels/${this.channel}/patch.json`;
      const sigUrl = `${channelUrl}.sig`;
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (this.lastEtag) headers['If-None-Match'] = this.lastEtag;

      const res = await this.fetchFn(channelUrl, { method: 'GET', headers });
      if (res.status === 304) {
        return { updateStaged: false, notModified: true, status: this.getStatus() };
      }
      if (!res.ok) {
        this.lastCheckError = `Static channel check returned HTTP ${res.status}`;
        return { updateStaged: false, status: this.getStatus() };
      }

      const rawJsonBytes = new Uint8Array(await res.arrayBuffer());
      const sigRes = await this.fetchFn(sigUrl, { method: 'GET' });
      if (!sigRes.ok) {
        this.lastCheckError = `Missing detached channel signature (${sigUrl} -> HTTP ${sigRes.status})`;
        return { updateStaged: false, status: this.getStatus() };
      }
      const sigText = (await sigRes.text()).trim();
      if (!verifyDetachedBytes(rawJsonBytes, sigText, this.manifest.otaPublicKeyHex)) {
        this.lastCheckError = 'OTA_SIGNATURE_INVALID: Channel patch.json.sig Ed25519 check failed';
        return { updateStaged: false, status: this.getStatus() };
      }

      const etag = res.headers.get('etag') ?? res.headers.get('ETag');
      if (etag) this.lastEtag = etag;

      const catalog = PatchChannelManifestSchema.parse(
        JSON.parse(Buffer.from(rawJsonBytes).toString('utf8')),
      );
      if (catalog.productCode !== this.manifest.productCode) {
        this.lastCheckError = `Channel productCode mismatch: ${catalog.productCode}`;
        return { updateStaged: false, status: this.getStatus() };
      }

      const target = packName ? catalog.packs[packName] : catalog.latest;
      if (!target) {
        return { updateStaged: false, status: this.getStatus() };
      }

      const cur = this.getStatus();
      if (
        cur.activePatchId === target.manifest.patchId ||
        cur.stagedUpdate?.patchId === target.manifest.patchId
      ) {
        return { updateStaged: false, status: cur };
      }

      const dlRes = await this.fetchFn(target.url, { method: 'GET' });
      if (!dlRes.ok) {
        this.lastCheckError = `Bundle download returned HTTP ${dlRes.status}`;
        return { updateStaged: false, status: this.getStatus() };
      }

      const bundleBytes = Buffer.from(await dlRes.arrayBuffer());
      const actualBundleSha = crypto.createHash('sha256').update(bundleBytes).digest('hex');
      if (bundleBytes.length !== target.bundleSizeBytes) {
        this.lastCheckError = `Bundle size mismatch (${bundleBytes.length} !== ${target.bundleSizeBytes})`;
        return { updateStaged: false, status: this.getStatus() };
      }
      void actualBundleSha;
      this.stageFromBytes(bundleBytes);
      return { updateStaged: true, status: this.getStatus() };
    } catch (err) {
      this.lastCheckError = err instanceof Error ? err.message : String(err);
      return { updateStaged: false, status: this.getStatus() };
    }
  }

  public stageFromBytes(bundleBuffer: Buffer): PatchManifest {
    const unpacked = unpackAndVerifyPatchBundle(
      bundleBuffer,
      this.manifest.otaPublicKeyHex,
      this.manifest.productCode,
    );

    fs.rmSync(this.stagedDir, { recursive: true, force: true });
    fs.mkdirSync(this.stagedDir, { recursive: true });
    const stagedRoot = path.resolve(this.stagedDir);

    for (const file of unpacked.files) {
      const rel = sanitizeBundleRelativePath(file.relativePath);
      const targetPath = path.resolve(stagedRoot, ...rel.split('/'));
      if (!targetPath.startsWith(stagedRoot + path.sep)) {
        throw new Error('OTA_PATH_TRAVERSAL: Blocked write outside staged directory.');
      }
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, file.content);
    }

    fs.writeFileSync(
      path.join(this.stagedDir, 'manifest.json'),
      JSON.stringify(unpacked.manifest, null, 2),
      'utf8',
    );
    return unpacked.manifest;
  }

  public async applyStagedUpdate(): Promise<{ applied: PatchManifest; status: OtaStatus }> {
    const stagedManifest = this.readManifestInDir(this.stagedDir);
    if (!stagedManifest) {
      throw new Error('OTA_NO_STAGED_UPDATE: No verified staged update awaiting confirmation.');
    }

    const currentManifest = this.readManifestInDir(this.currentDir);
    swapDirAtomic({
      stagedDir: this.stagedDir,
      currentDir: this.currentDir,
      previousDir: this.previousDir,
      hasCurrent: Boolean(currentManifest),
    });

    fs.writeFileSync(
      this.pendingHealthFile,
      JSON.stringify({
        patchId: stagedManifest.patchId,
        version: stagedManifest.version,
        appliedAtMs: Date.now(),
      }),
      'utf8',
    );

    if (this.onApplied) {
      await this.onApplied(stagedManifest);
    }

    return { applied: stagedManifest, status: this.getStatus() };
  }

  public async rollback(): Promise<{ rolledBackTo: string; status: OtaStatus }> {
    const previousManifest = this.readManifestInDir(this.previousDir);
    const tmpRollback = path.join(this.updatesDir, `.rollback-tmp-${process.pid}`);
    fs.rmSync(tmpRollback, { recursive: true, force: true });

    let rolledBackTo = `factory-v${this.currentAppVersion}`;
    if (previousManifest && fs.existsSync(this.previousDir)) {
      fs.renameSync(this.previousDir, tmpRollback);
      fs.rmSync(this.currentDir, { recursive: true, force: true });
      fs.renameSync(tmpRollback, this.currentDir);
      fs.mkdirSync(this.previousDir, { recursive: true });
      rolledBackTo = previousManifest.patchId;
    } else {
      fs.rmSync(this.currentDir, { recursive: true, force: true });
      fs.mkdirSync(this.currentDir, { recursive: true });
    }

    if (fs.existsSync(this.pendingHealthFile)) {
      fs.rmSync(this.pendingHealthFile, { force: true });
    }

    return { rolledBackTo, status: this.getStatus() };
  }

  public markBootHealthy(): void {
    if (fs.existsSync(this.pendingHealthFile)) {
      fs.rmSync(this.pendingHealthFile, { force: true });
    }
  }
}
