# Changelog

All notable changes to `astrake-updater` are documented in this file.

## [0.2.0] - 2026-12-18

- Scoped `@astrake/updater` and `@astrake/updater-mcp` strictly to client OTA polling, `ASTRAKE_PATCH_V1` bundle verification, atomic directory swap (`swapDirAtomic`), `astrake-tauri-updater` recovery points, `init`, `pack-patch`, `verify`, and `doctor`.
- Removed internal release server, upload gateway, and vendor key-custody utilities from the public SDK repository.
