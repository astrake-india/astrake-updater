use crate::recovery::{RecoveryPointConfig, RecoveryPointManager, RecoveryPointManifest};

/// Product-provided lifecycle hooks invoked during safe desktop upgrade or rollback.
pub trait SafeUpdateHooks: Send + Sync {
    /// Fail cleanly if a live critical operation is running (e.g. active PA broadcast or video export).
    fn preflight_check(&self) -> Result<(), String>;

    /// Trigger product database backup (e.g. SQLite WAL checkpoint or `pg_dump` via API) before stopping sidecars.
    fn backup_database(&self) -> Result<(), String>;

    /// Gracefully stop all bundled sidecar processes so binaries and data files are unlocked.
    fn stop_sidecars(&self) -> Result<(), String>;

    /// Optionally restart sidecars if preflight/install aborts or after rollback.
    fn restart_sidecars(&self) -> Result<(), String> {
        Ok(())
    }
}

pub struct SafeUpdateOrchestrator {
    recovery: RecoveryPointManager,
}

impl SafeUpdateOrchestrator {
    pub fn new(config: RecoveryPointConfig) -> Self {
        Self {
            recovery: RecoveryPointManager::new(config),
        }
    }

    pub fn recovery_manager(&self) -> &RecoveryPointManager {
        &self.recovery
    }

    /// Executes: preflight_check -> backup_database -> stop_sidecars -> create_recovery_point("pre-upgrade").
    /// If backup or recovery fails after stopping sidecars, callers can invoke `hooks.restart_sidecars()`.
    pub fn prepare_safe_upgrade(
        &self,
        hooks: &dyn SafeUpdateHooks,
        current_version: &str,
        target_version: &str,
    ) -> Result<RecoveryPointManifest, String> {
        hooks.preflight_check()?;
        hooks.backup_database()?;
        hooks.stop_sidecars()?;
        self.recovery.create_recovery_point(
            current_version,
            "pre-upgrade",
            Some(target_version),
        )
    }

    pub fn rollback_with_hooks(
        &self,
        hooks: &dyn SafeUpdateHooks,
        recovery_id: &str,
    ) -> Result<RecoveryPointManifest, String> {
        hooks.stop_sidecars()?;
        let restored = self.recovery.verify_and_restore(recovery_id)?;
        hooks.restart_sidecars()?;
        Ok(restored)
    }
}
