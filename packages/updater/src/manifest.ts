import { z } from 'zod';

export const UPDATE_CHANNELS = ['stable', 'beta', 'hotfix', 'dev'] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];

export const ARTIFACT_KINDS = [
  'tauri-desktop',
  'delta-patch',
  'firmware',
  'server-installer',
  'model-pack',
  'mobile-apk',
  'public-doc',
  'public-installer',
] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

export const PATCH_TIERS = [
  'hot-patch',
  'component-delta',
  'model-pack',
  'firmware-bundle',
] as const;
export type PatchTier = (typeof PATCH_TIERS)[number];

export const DEFAULT_EDGE_ORIGIN = 'https://updates.example.com';

export const ProductUpdaterManifestSchema = z.object({
  formatVersion: z.literal(1).default(1),
  productCode: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,31}$/),
  displayName: z.string().min(2).max(120),
  edgeBaseUrl: z.string().url().optional(),
  channels: z.array(z.enum(UPDATE_CHANNELS)).min(1).default(['stable', 'beta', 'hotfix']),
  artifacts: z.array(z.enum(ARTIFACT_KINDS)).min(1).default(['tauri-desktop']),
  otaPublicKeyHex: z.string().regex(/^[0-9a-fA-F]{64}$/),
  tauriMinisignPubkey: z.string().optional(),
  patchExtension: z.string().regex(/^\.[a-z0-9-]+$/).optional(),
  domainPrefix: z.string().min(8).max(96).optional(),
});

export type ProductUpdaterManifestInput = z.input<typeof ProductUpdaterManifestSchema>;
export type ProductUpdaterManifest = z.output<typeof ProductUpdaterManifestSchema> & {
  edgeBaseUrl: string;
  patchExtension: string;
  domainPrefix: string;
};

export function defineProductUpdaterManifest(
  input: ProductUpdaterManifestInput,
): ProductUpdaterManifest {
  const normalizedInput = {
    ...input,
    productCode:
      typeof input.productCode === 'string'
        ? input.productCode.trim().toLowerCase()
        : input.productCode,
  };
  const parsed = ProductUpdaterManifestSchema.parse(normalizedInput);
  const code = parsed.productCode.toLowerCase();
  const upper = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const edgeBaseUrl = (
    parsed.edgeBaseUrl || `${DEFAULT_EDGE_ORIGIN}/products/${code}`
  ).replace(/\/+$/, '');
  const rawDomain = parsed.domainPrefix || `ASTRAKE-${upper}-OTA-V1:`;
  return {
    ...parsed,
    productCode: code,
    otaPublicKeyHex: parsed.otaPublicKeyHex.toLowerCase(),
    edgeBaseUrl,
    patchExtension: parsed.patchExtension || `.${code}-patch`,
    domainPrefix: rawDomain.endsWith(':') ? rawDomain : `${rawDomain}:`,
  };
}

export const PatchFileEntrySchema = z.object({
  relativePath: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  sizeBytes: z.number().int().nonnegative(),
});
export type PatchFileEntry = z.infer<typeof PatchFileEntrySchema>;

export const PatchManifestSchema = z.object({
  patchId: z.string().min(3).max(128),
  productCode: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,31}$/),
  version: z.string().min(1),
  baseVersionMin: z.string().min(1),
  tier: z.enum(PATCH_TIERS),
  channel: z.enum(UPDATE_CHANNELS),
  releasedAt: z.string().min(1),
  releaseNotes: z.string().default(''),
  files: z.array(PatchFileEntrySchema),
  bundleSha256: z.string().regex(/^[0-9a-f]{64}$/),
  signatureEd25519: z.string().min(64),
});
export type PatchManifest = z.infer<typeof PatchManifestSchema>;

export const DesktopPlatformArtifactSchema = z.object({
  signature: z.string().min(1),
  url: z.string().url(),
});

export const DesktopChannelManifestSchema = z.object({
  version: z.string().min(1),
  notes: z.string().optional(),
  pub_date: z.string().min(1),
  platforms: z.record(z.string(), DesktopPlatformArtifactSchema),
});
export type DesktopChannelManifest = z.infer<typeof DesktopChannelManifestSchema>;

export const PatchCatalogEntrySchema = z.object({
  manifest: PatchManifestSchema,
  url: z.string().url(),
  bundleSizeBytes: z.number().int().positive(),
});
export type PatchCatalogEntry = z.infer<typeof PatchCatalogEntrySchema>;

export const PatchChannelManifestSchema = z.object({
  schemaVersion: z.literal(1),
  productCode: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,31}$/),
  channel: z.enum(UPDATE_CHANNELS),
  publishedAt: z.string().min(1),
  latest: PatchCatalogEntrySchema.nullable(),
  packs: z.record(z.string(), PatchCatalogEntrySchema).default({}),
});
export type PatchChannelManifest = z.infer<typeof PatchChannelManifestSchema>;

export const FirmwareArtifactMetaSchema = z.object({
  filename: z.string().min(1),
  url: z.string().url(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().positive(),
  ed25519Sig: z.string().min(64),
});
export type FirmwareArtifactMeta = z.infer<typeof FirmwareArtifactMetaSchema>;

export const FirmwareChannelManifestSchema = z.object({
  schemaVersion: z.literal(1),
  productCode: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,31}$/),
  channel: z.enum(UPDATE_CHANNELS),
  publishedAt: z.string().min(1),
  models: z.record(
    z.string(),
    z.object({
      version: z.string().min(1),
      minAppVersion: z.string().optional(),
      releaseNotes: z.string().optional(),
      ota: FirmwareArtifactMetaSchema,
      usbFull: FirmwareArtifactMetaSchema.optional(),
    }),
  ),
});
export type FirmwareChannelManifest = z.infer<typeof FirmwareChannelManifestSchema>;

export const ServerPlatformArtifactSchema = z.object({
  filename: z.string().min(1),
  url: z.string().url(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().positive(),
  minRuntimeVersion: z.string().optional(),
});
export type ServerPlatformArtifact = z.infer<typeof ServerPlatformArtifactSchema>;

export const ServerChannelManifestSchema = z.object({
  productCode: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,31}$/),
  channel: z.enum(UPDATE_CHANNELS),
  version: z.string().min(1),
  pubDate: z.string().min(1),
  notes: z.string().default(''),
  platforms: z.record(z.string(), ServerPlatformArtifactSchema),
});
export type ServerChannelManifest = z.infer<typeof ServerChannelManifestSchema>;

export const MOBILE_PLATFORM_KEYS = ['android-apk', 'ios-ipa'] as const;
export type MobilePlatformKey = (typeof MOBILE_PLATFORM_KEYS)[number];

export const MobilePlatformArtifactSchema = z.object({
  filename: z.string().min(1),
  url: z.string().url(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().positive(),
  minOsVersion: z.string().optional(),
});
export type MobilePlatformArtifact = z.infer<typeof MobilePlatformArtifactSchema>;

export const MobileChannelManifestSchema = z.object({
  productCode: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,31}$/),
  channel: z.enum(UPDATE_CHANNELS),
  version: z.string().min(1),
  versionCode: z.number().int().positive(),
  pubDate: z.string().min(1),
  notes: z.string().default(''),
  platforms: z.partialRecord(z.enum(MOBILE_PLATFORM_KEYS), MobilePlatformArtifactSchema),
});
export type MobileChannelManifest = z.infer<typeof MobileChannelManifestSchema>;

export const PUBLIC_DOWNLOAD_CATEGORIES = [
  'installer',
  'mobile-app',
  'guidebook',
  'quick-card',
  'datasheet',
  'firmware',
  'sbom',
  'other',
] as const;
export type PublicDownloadCategory = (typeof PUBLIC_DOWNLOAD_CATEGORIES)[number];

export const PUBLIC_DOWNLOAD_VISIBILITIES = [
  'public',
  'unlisted',
  'archived',
  'yanked',
] as const;
export type PublicDownloadVisibility = (typeof PUBLIC_DOWNLOAD_VISIBILITIES)[number];

export const PublicDownloadItemSchema = z.object({
  id: z.string().min(1),
  category: z.enum(PUBLIC_DOWNLOAD_CATEGORIES),
  title: z.string().min(1).max(200),
  description: z.string().max(1000).default(''),
  platform: z.string().min(1).max(64).default('universal'),
  filename: z.string().min(1).max(255),
  url: z.string().url(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i),
  sizeBytes: z.number().int().positive(),
  mimeType: z.string().min(1).max(160),
  sigUrl: z.string().url().optional(),
  viewUrl: z.string().url().optional(),
  isDefault: z.boolean().optional(),
});
export type PublicDownloadItem = z.infer<typeof PublicDownloadItemSchema>;

export const PublicDownloadReleaseSchema = z.object({
  version: z.string().min(1).max(64),
  releasedAt: z.string().min(1),
  releaseNotes: z.string().default(''),
  status: z.enum(['latest', 'archived']),
  items: z.array(PublicDownloadItemSchema),
});
export type PublicDownloadRelease = z.infer<typeof PublicDownloadReleaseSchema>;

export const PublicDownloadsCatalogSchema = z.object({
  schemaVersion: z.literal(1),
  publicSlug: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,31}$/),
  displayName: z.string().min(2).max(120),
  generatedAt: z.string().min(1),
  latestVersion: z.string().nullable(),
  releases: z.array(PublicDownloadReleaseSchema),
});
export type PublicDownloadsCatalog = z.infer<typeof PublicDownloadsCatalogSchema>;
