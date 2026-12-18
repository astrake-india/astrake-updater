pub mod orchestrator;
pub mod recovery;
pub mod tauri_bridge;

pub use orchestrator::{SafeUpdateHooks, SafeUpdateOrchestrator};
pub use recovery::{
    sha256_hex, RecoveryPointConfig, RecoveryPointManager, RecoveryPointManifest,
    SnapshotFileEntry, SnapshotTarget,
};

#[cfg(feature = "tauri-v2")]
pub use tauri_bridge::bridge::{check_and_download_tauri_update, UpdateProgressEvent};
