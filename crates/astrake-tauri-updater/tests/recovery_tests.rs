use astrake_tauri_updater::{
    RecoveryPointConfig, SafeUpdateHooks, SafeUpdateOrchestrator,
};
use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};

struct MockHooks {
    block_preflight: bool,
    backed_up: AtomicBool,
    stopped: AtomicBool,
    restarted: AtomicBool,
}

impl SafeUpdateHooks for MockHooks {
    fn preflight_check(&self) -> Result<(), String> {
        if self.block_preflight {
            Err("Active broadcast/export in progress".to_string())
        } else {
            Ok(())
        }
    }

    fn backup_database(&self) -> Result<(), String> {
        self.backed_up.store(true, Ordering::SeqCst);
        Ok(())
    }

    fn stop_sidecars(&self) -> Result<(), String> {
        self.stopped.store(true, Ordering::SeqCst);
        Ok(())
    }

    fn restart_sidecars(&self) -> Result<(), String> {
        self.restarted.store(true, Ordering::SeqCst);
        Ok(())
    }
}

#[test]
fn recovery_points_prune_to_max_3_and_verify_integrity_before_restore() {
    let tmp = std::env::temp_dir().join(format!("astrake-rp-test-{}", std::process::id()));
    let _ = fs::remove_dir_all(&tmp);
    fs::create_dir_all(&tmp).unwrap();

    let db_file = tmp.join("app.db");
    fs::write(&db_file, b"v1-database-content").unwrap();

    let cfg = RecoveryPointConfig::new(&tmp)
        .with_max_points(3)
        .with_target("data/app.db", &db_file);
    let orchestrator = SafeUpdateOrchestrator::new(cfg);

    let blocked_hooks = MockHooks {
        block_preflight: true,
        backed_up: AtomicBool::new(false),
        stopped: AtomicBool::new(false),
        restarted: AtomicBool::new(false),
    };
    assert!(orchestrator
        .prepare_safe_upgrade(&blocked_hooks, "0.1.0", "0.2.0")
        .is_err());
    assert!(!blocked_hooks.stopped.load(Ordering::SeqCst));

    let hooks = MockHooks {
        block_preflight: false,
        backed_up: AtomicBool::new(false),
        stopped: AtomicBool::new(false),
        restarted: AtomicBool::new(false),
    };
    let rp1 = orchestrator
        .prepare_safe_upgrade(&hooks, "0.1.0", "0.2.0")
        .unwrap();
    assert!(hooks.backed_up.load(Ordering::SeqCst));
    assert!(hooks.stopped.load(Ordering::SeqCst));

    // Create 3 more points to verify max=3 pruning
    fs::write(&db_file, b"v2-database-content").unwrap();
    let _rp2 = orchestrator
        .recovery_manager()
        .create_recovery_point("0.2.0", "manual", None)
        .unwrap();
    let _rp3 = orchestrator
        .recovery_manager()
        .create_recovery_point("0.2.1", "manual", None)
        .unwrap();
    let _rp4 = orchestrator
        .recovery_manager()
        .create_recovery_point("0.2.2", "manual", None)
        .unwrap();

    let list = orchestrator.recovery_manager().list_recovery_points();
    assert_eq!(list.len(), 3);
    assert!(!list.iter().any(|p| p.id == rp1.id));

    // Tamper snapshot file of newest recovery point -> restore MUST reject before overwriting live DB
    let newest_id = list[0].id.clone();
    let snap_file = tmp.join("recovery").join(&newest_id).join("data/app.db");
    fs::write(&snap_file, b"corrupted-bytes").unwrap();
    fs::write(&db_file, b"live-good-bytes").unwrap();
    assert!(orchestrator
        .rollback_with_hooks(&hooks, &newest_id)
        .is_err());
    assert_eq!(fs::read(&db_file).unwrap(), b"live-good-bytes");

    // Valid rollback on an untampered point restores live DB
    let clean_id = list[1].id.clone();
    let restored = orchestrator.rollback_with_hooks(&hooks, &clean_id).unwrap();
    assert_eq!(restored.id, clean_id);
    assert!(hooks.restarted.load(Ordering::SeqCst));

    let _ = fs::remove_dir_all(&tmp);
}
