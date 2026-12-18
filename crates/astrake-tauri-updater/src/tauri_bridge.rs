#[cfg(feature = "tauri-v2")]
pub mod bridge {
    use serde::Serialize;
    use tauri::{AppHandle, Emitter};
    use tauri_plugin_updater::UpdaterExt;

    #[derive(Debug, Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct UpdateProgressEvent {
        pub stage: String,
        pub downloaded_bytes: usize,
        pub total_bytes: Option<u64>,
    }

    pub async fn check_and_download_tauri_update(
        app: &AppHandle,
    ) -> Result<Option<(tauri_plugin_updater::Update, Vec<u8>)>, String> {
        let updater = app
            .updater()
            .map_err(|e| format!("Failed to initialize Tauri updater: {e}"))?;
        let maybe_update = updater
            .check()
            .await
            .map_err(|e| format!("Update check failed: {e}"))?;
        let Some(update) = maybe_update else {
            return Ok(None);
        };

        let app_for_progress = app.clone();
        let mut downloaded = 0usize;
        let bytes = update
            .download(
                move |chunk_len, total_len| {
                    downloaded += chunk_len;
                    let _ = app_for_progress.emit(
                        "astrake-updater://progress",
                        UpdateProgressEvent {
                            stage: "downloading".to_string(),
                            downloaded_bytes: downloaded,
                            total_bytes: total_len,
                        },
                    );
                },
                || {},
            )
            .await
            .map_err(|e| format!("Update download failed: {e}"))?;

        Ok(Some((update, bytes)))
    }
}
