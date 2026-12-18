# astrake-tauri-updater

Reusable Rust crate for safe desktop upgrades & automatic pre-upgrade Recovery Points (max 3) with SHA-256 integrity verification before restore.

Enable the `tauri-v2` feature in your Tauri desktop crate (`astrake-tauri-updater = { version = "0.1", features = ["tauri-v2"] }`) to attach `tauri-plugin-updater` progress events and installer handoff.
