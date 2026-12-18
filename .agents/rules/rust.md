# Rust Rules (`astrake-tauri-updater`)
- Keep default features headless-testable (`cargo test --workspace`) AND ensure `--all-features` (`tauri-v2`) compiles cleanly in CI.
- `RecoveryPointManager::verify_and_restore` MUST verify SHA-256 of every snapshot file BEFORE mutating any live file.
