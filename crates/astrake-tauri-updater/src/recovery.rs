use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static RECOVERY_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotFileEntry {
    pub rel_path: String,
    pub restore_to: String,
    pub sha256: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryPointManifest {
    pub id: String,
    pub version: String,
    pub target_version: Option<String>,
    pub reason: String,
    pub created_at_utc: u64,
    pub exe_path: String,
    pub files: Vec<SnapshotFileEntry>,
    pub total_bytes: u64,
}

#[derive(Debug, Clone)]
pub struct SnapshotTarget {
    pub snap_rel_path: String,
    pub live_path: PathBuf,
}

#[derive(Debug, Clone)]
pub struct RecoveryPointConfig {
    pub app_data_dir: PathBuf,
    pub max_recovery_points: usize,
    pub targets: Vec<SnapshotTarget>,
}

impl RecoveryPointConfig {
    pub fn new(app_data_dir: impl Into<PathBuf>) -> Self {
        Self {
            app_data_dir: app_data_dir.into(),
            max_recovery_points: 3,
            targets: Vec::new(),
        }
    }

    pub fn with_target(
        mut self,
        snap_rel_path: impl Into<String>,
        live_path: impl Into<PathBuf>,
    ) -> Self {
        self.targets.push(SnapshotTarget {
            snap_rel_path: snap_rel_path.into(),
            live_path: live_path.into(),
        });
        self
    }

    pub fn with_max_points(mut self, max_points: usize) -> Self {
        self.max_recovery_points = max_points.max(1);
        self
    }
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

pub struct RecoveryPointManager {
    config: RecoveryPointConfig,
}

impl RecoveryPointManager {
    pub fn new(config: RecoveryPointConfig) -> Self {
        Self { config }
    }

    fn recovery_root(&self) -> PathBuf {
        self.config.app_data_dir.join("recovery")
    }

    fn copy_target_into_snapshot(
        src: &Path,
        rp_dir: &Path,
        rel_path: &str,
        files: &mut Vec<SnapshotFileEntry>,
        total_bytes: &mut u64,
    ) -> Result<(), String> {
        if !src.exists() {
            return Ok(());
        }
        if src.is_dir() {
            let entries = fs::read_dir(src)
                .map_err(|e| format!("Failed reading directory {}: {e}", src.display()))?;
            for entry in entries.flatten() {
                let p = entry.path();
                if let Some(name) = p.file_name().and_then(|s| s.to_str()) {
                    let child_rel = format!("{rel_path}/{name}");
                    Self::copy_target_into_snapshot(&p, rp_dir, &child_rel, files, total_bytes)?;
                }
            }
            return Ok(());
        }

        let data =
            fs::read(src).map_err(|e| format!("Failed reading {}: {e}", src.display()))?;
        let digest = sha256_hex(&data);
        let size_bytes = data.len() as u64;
        let dst = rp_dir.join(rel_path);
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed creating snapshot dir {}: {e}", parent.display()))?;
        }
        fs::write(&dst, &data)
            .map_err(|e| format!("Failed writing snapshot file {}: {e}", dst.display()))?;
        files.push(SnapshotFileEntry {
            rel_path: rel_path.to_string(),
            restore_to: src.to_string_lossy().to_string(),
            sha256: digest,
            size_bytes,
        });
        *total_bytes += size_bytes;
        Ok(())
    }

    pub fn create_recovery_point(
        &self,
        current_version: &str,
        reason: &str,
        target_version: Option<&str>,
    ) -> Result<RecoveryPointManifest, String> {
        let secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let seq = RECOVERY_SEQ.fetch_add(1, Ordering::Relaxed);
        let id = format!("rp-{secs}-{seq}");
        let rec_root = self.recovery_root();
        let rp_dir = rec_root.join(&id);
        fs::create_dir_all(&rp_dir)
            .map_err(|e| format!("Failed creating recovery point dir: {e}"))?;

        let mut files = Vec::new();
        let mut total_bytes = 0u64;

        for target in &self.config.targets {
            Self::copy_target_into_snapshot(
                &target.live_path,
                &rp_dir,
                &target.snap_rel_path,
                &mut files,
                &mut total_bytes,
            )?;
        }

        let exe_path = std::env::current_exe()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();

        let manifest = RecoveryPointManifest {
            id,
            version: current_version.to_string(),
            target_version: target_version.map(str::to_string),
            reason: reason.to_string(),
            created_at_utc: secs,
            exe_path,
            files,
            total_bytes,
        };

        let json = serde_json::to_string_pretty(&manifest)
            .map_err(|e| format!("Failed serializing recovery manifest: {e}"))?;
        fs::write(rp_dir.join("manifest.json"), json)
            .map_err(|e| format!("Failed writing recovery manifest: {e}"))?;

        // Prune oldest recovery points exceeding max_recovery_points
        let mut existing = self.list_recovery_points();
        if existing.len() > self.config.max_recovery_points {
            for stale in existing.drain(self.config.max_recovery_points..) {
                let _ = fs::remove_dir_all(rec_root.join(&stale.id));
            }
        }

        Ok(manifest)
    }

    pub fn list_recovery_points(&self) -> Vec<RecoveryPointManifest> {
        let rec_root = self.recovery_root();
        if !rec_root.exists() {
            return Vec::new();
        }
        let mut list = Vec::new();
        if let Ok(entries) = fs::read_dir(&rec_root) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    if let Ok(raw) = fs::read_to_string(p.join("manifest.json")) {
                        if let Ok(m) = serde_json::from_str::<RecoveryPointManifest>(&raw) {
                            list.push(m);
                        }
                    }
                }
            }
        }
        list.sort_by(|a, b| {
            b.created_at_utc
                .cmp(&a.created_at_utc)
                .then_with(|| b.id.cmp(&a.id))
        });
        list
    }

    pub fn verify_and_restore(&self, id: &str) -> Result<RecoveryPointManifest, String> {
        let clean = id.trim();
        if clean.is_empty()
            || clean.contains("..")
            || clean.contains('/')
            || clean.contains('\\')
        {
            return Err("Invalid recovery point ID".to_string());
        }
        let rp_dir = self.recovery_root().join(clean);
        let raw = fs::read_to_string(rp_dir.join("manifest.json"))
            .map_err(|e| format!("Recovery point manifest missing: {e}"))?;
        let manifest: RecoveryPointManifest = serde_json::from_str(&raw)
            .map_err(|e| format!("Corrupt recovery point manifest: {e}"))?;

        // Phase 1: verify SHA-256 of every snapshot file BEFORE mutating live state
        let mut verified_payloads: Vec<(PathBuf, Vec<u8>)> = Vec::with_capacity(manifest.files.len());
        for entry in &manifest.files {
            let snap_file = rp_dir.join(&entry.rel_path);
            let data = fs::read(&snap_file)
                .map_err(|_| format!("Recovery snapshot missing file '{}'", entry.rel_path))?;
            let actual_sha = sha256_hex(&data);
            if actual_sha != entry.sha256 {
                return Err(format!(
                    "Recovery integrity check failed on '{}' (expected {}, got {})",
                    entry.rel_path, entry.sha256, actual_sha
                ));
            }
            verified_payloads.push((PathBuf::from(&entry.restore_to), data));
        }

        // Phase 2: write verified files back to live targets
        for (dst, data) in verified_payloads {
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed creating restore dir {}: {e}", parent.display()))?;
            }
            let tmp = dst.with_extension("restore.tmp");
            fs::write(&tmp, &data)
                .map_err(|e| format!("Failed writing restore temp {}: {e}", tmp.display()))?;
            if fs::rename(&tmp, &dst).is_err() {
                let _ = fs::remove_file(&tmp);
                fs::write(&dst, &data)
                    .map_err(|e| format!("Failed restoring file {}: {e}", dst.display()))?;
            }
        }

        Ok(manifest)
    }
}
