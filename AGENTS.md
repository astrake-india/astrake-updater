# `astrake-updater` Agent Guide (`@astrake/updater`, `astrake-tauri-updater`, `@astrake/updater-mcp`)

Authoritative guide for AI coding agents working inside `astrake-updater` or integrating OTA/desktop updates into client applications.

## 1. Repository Layout
- `packages/updater` → Published npm package `@astrake/updater` (CLI: `astrake-updater`)
- `packages/mcp` → Published npm package `@astrake/updater-mcp` (MCP: `astrake-updater-mcp`)
- `crates/astrake-tauri-updater` → Published crates.io crate `astrake-tauri-updater`
- `apps/starter` → Minimal reference integration
- `skills/astrake-updater-integrate/` → Installable AI playbook for client integration
- `fixtures/golden-vectors/vectors.json` → Ed25519 manifest canonicalization & verification golden vectors

## 2. Non-Negotiable Rules
1. **Strictly Bun + Cargo:** Run `bun install`, `bun run validate`, and `cargo test --workspace`.
2. **Zero Product Hardcoding:** Everything is driven by `astrake.updater.json`.
3. **Zero-Drift Contracts:** Run `bun run emit-schemas && bun run gen-llms` after any API/schema edit.
4. **Secret Isolation:** Never commit Ed25519 private keys, `.key.enc`, `.pem`, `.p12`, or passphrase files.

## 3. Verification Pipeline
```bash
bun run validate
```
Runs schema emission, `llms.txt`/`llms-full.txt` drift check, workspace builds, TS typechecks, golden-vector parity, Bun tests, Rust `cargo test` + `cargo check --all-features`, and public-surface + tarball sanitization audits.
