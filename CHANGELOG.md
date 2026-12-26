# Changelog

All notable changes to `astrake-updater` are documented in this file.

## [0.4.0] - 2026-12-26

- Add `'public-doc'` and `'public-installer'` to `ARTIFACT_KINDS`.
- Export `PUBLIC_DOWNLOAD_CATEGORIES`, `PUBLIC_DOWNLOAD_VISIBILITIES`, `PublicDownloadItemSchema`, `PublicDownloadReleaseSchema`, and `PublicDownloadsCatalogSchema` (and corresponding TypeScript types).
- Export `verifyPublicDownloadsCatalog()` supporting detached Ed25519 signature verification (base64 or hex) for signed `downloads.json` catalogs.

## [0.3.0] - 2026-12-22

- Add `'dev'` channel to `UPDATE_CHANNELS` (`['stable', 'beta', 'hotfix', 'dev']`, keeping manifest default `['stable', 'beta', 'hotfix']` for backwards compatibility).
- Add `'mobile-apk'` to `ARTIFACT_KINDS`.
- Export `ServerPlatformArtifactSchema`, `ServerChannelManifestSchema`, `MobilePlatformArtifactSchema`, `MobileChannelManifestSchema`, and `MOBILE_PLATFORM_KEYS` (`android-apk`, `ios-ipa`).
- Export `verifyChannelManifestSignature()` and `checkServerChannelUpdate()` helpers supporting online and offline detached Ed25519 `.json.sig` verification and SHA-256 archive checks.
- Extend `verifyLiveRelease()` to inspect and verify `server.json(.sig)` and `mobile.json(.sig)` channel manifests and artifacts.
- Update `channel-manifest.schema.json` and `@astrake/updater-mcp` tool schemas for `'dev'` and `'mobile-apk'`.

## [0.2.0] - 2026-12-18

- Scoped `@astrake/updater` and `@astrake/updater-mcp` strictly to client OTA polling, `ASTRAKE_PATCH_V1` bundle verification, atomic directory swap (`swapDirAtomic`), `astrake-tauri-updater` recovery points, `init`, `pack-patch`, `verify`, and `doctor`.
- Removed internal release server, upload gateway, and vendor key-custody utilities from the public SDK repository.
