---
name: astrake-updater-integrate
description: Step-by-step playbook for AI coding agents integrating @astrake/updater, astrake-tauri-updater, and static OTA channels into any product.
---

# Integrating `@astrake/updater` & `astrake-tauri-updater`

## Step 1 — Read Verified Contracts First
Inspect the bundled contract docs inside your installed package before editing code:
- `node_modules/@astrake/updater/llms-full.txt`
- `node_modules/@astrake/updater/schemas/product-updater.schema.json`
- `node_modules/@astrake/updater/schemas/channel-manifest.schema.json`
- `node_modules/@astrake/updater/schemas/patch-manifest.schema.json`

## Step 2 — Scaffold Updater Manifest & Client Wrapper
```bash
bunx astrake-updater init --product <product_code> --name "<Display Name>" --artifacts tauri-desktop,delta-patch --json
```
Configure `edgeBaseUrl` in `astrake.updater.json` to your static HTTPS release base URL.

## Step 3 — Wire Tauri v2 Desktop Safe Updates (If Desktop App Exists)
1. Enable `tauri-plugin-updater` and `bundle.createUpdaterArtifacts: true` in `tauri.conf.json`, pointing `plugins.updater.endpoints` to `<edgeBaseUrl>/channels/stable/desktop.json`.
2. Add `astrake-tauri-updater = { version = "0.3", features = ["tauri-v2"] }` to `src-tauri/Cargo.toml`.
3. Implement `SafeUpdateHooks` (`preflight_check`, `backup_database`, `stop_sidecars`, `restart_sidecars`) and wrap `SafeUpdateOrchestrator` + `RecoveryPointConfig::new(&app_data_dir).with_max_points(3)`.

## Step 4 — Wire Server, Mobile & Delta Patch Channels
- **Delta / Model Packs (`delta-patch`, `model-pack`):** Use `OtaClient` to poll `<edgeBaseUrl>/channels/<ch>/patch.json` + `.sig`, stage offline `.patch` bundles via `client.stageFromBytes(buf)`, apply atomically via `client.applyStagedUpdate()`, and support 1-click `client.rollback()`.
- **Server Installers (`server-installer`):** Use `checkServerChannelUpdate()` and `verifyChannelManifestSignature()` to verify detached Ed25519 signatures on `<edgeBaseUrl>/channels/<ch>/server.json` + `.sig` (`dev`, `beta`, `stable`, `hotfix`) and check SHA-256 archive hashes online or offline before staging upgrades.
- **Mobile Releases (`mobile-apk`):** Validate `<edgeBaseUrl>/channels/<ch>/mobile.json` + `.sig` against `MobileChannelManifestSchema` (`android-apk`, `ios-ipa`).

## Step 5 — Run the Doctor Audit Gate
```bash
bunx astrake-updater doctor --manifest ./astrake.updater.json --json
```
Verify `ok: true` and `security.no_secrets_in_repo` passes before committing.
