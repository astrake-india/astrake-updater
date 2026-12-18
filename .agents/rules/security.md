# Security Rules (`astrake-updater`)
- Never commit `.key.enc`, `.pem`, `.p12`, `-ota-passphrase`, or `.env` files.
- `@astrake/updater-mcp` must strictly block access to private signing keys and passphrases.
