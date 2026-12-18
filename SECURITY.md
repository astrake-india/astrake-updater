# Security Policy

- Private OTA Ed25519 signing keys MUST NEVER enter source repositories or published packages.
- Only public verification keys (`otaPublicKeyHex`, `tauriMinisignPubkey`) are stored in `astrake.updater.json` or `tauri.conf.json`.
- `@astrake/updater-mcp` enforces path-level blocking on `.key.enc`, `.pem`, `.p12`, `.pfx`, and passphrase files.
- Report vulnerabilities to security@astrake.com or office@astrake.com.
