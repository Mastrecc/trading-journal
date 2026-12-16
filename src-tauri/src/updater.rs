use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_updater::UpdaterExt;
use url::Url;

use crate::config::load_config;
use crate::storage::StoragePaths;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub configured: bool,
    pub update_available: bool,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub release_notes: Option<String>,
    pub message: String,
}

fn resolve_updater_url(
    paths: &StoragePaths,
    override_url: Option<String>,
) -> Result<(Option<Url>, Option<String>), String> {
    let cfg = load_config(&paths.config_path)?;
    let raw = override_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            cfg.updater_endpoint
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });

    let Some(url_str) = raw else {
        return Ok((None, cfg.updater_pubkey));
    };

    let parsed = Url::parse(&url_str)
        .map_err(|e| format!("Invalid update feed URL '{}': {}", url_str, e))?;
    Ok((Some(parsed), cfg.updater_pubkey))
}

#[tauri::command]
pub async fn check_for_updates(
    app: AppHandle,
    paths: State<'_, StoragePaths>,
    endpoint_override: Option<String>,
) -> Result<UpdateCheckResult, String> {
    let current_version = app.package_info().version.to_string();
    let (url_opt, pubkey_opt) = resolve_updater_url(&paths, endpoint_override)?;

    let Some(endpoint) = url_opt else {
        return Ok(UpdateCheckResult {
            configured: false,
            update_available: false,
            current_version,
            latest_version: None,
            release_notes: None,
            message: "Update feed URL not configured yet. Add your GitHub Releases latest.json URL in Settings.".to_string(),
        });
    };

    let mut builder = app
        .updater_builder()
        .endpoints(vec![endpoint])
        .map_err(|e| format!("Failed to configure updater endpoint: {e}"))?;

    if let Some(pk) = pubkey_opt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        builder = builder.pubkey(pk.to_string());
    }

    let updater = builder
        .build()
        .map_err(|e| format!("Updater initialization failed (check public key / endpoint): {e}"))?;

    match updater.check().await {
        Ok(Some(update)) => Ok(UpdateCheckResult {
            configured: true,
            update_available: true,
            current_version,
            latest_version: Some(update.version.clone()),
            release_notes: update.body.clone(),
            message: format!("New version {} is available!", update.version),
        }),
        Ok(None) => Ok(UpdateCheckResult {
            configured: true,
            update_available: false,
            current_version: current_version.clone(),
            latest_version: Some(current_version),
            release_notes: None,
            message: "You are already on the latest version.".to_string(),
        }),
        Err(e) => Err(format!("Failed to check for updates: {e}")),
    }
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    paths: State<'_, StoragePaths>,
    endpoint_override: Option<String>,
) -> Result<String, String> {
    let (url_opt, pubkey_opt) = resolve_updater_url(&paths, endpoint_override)?;
    let Some(endpoint) = url_opt else {
        return Err("No update feed URL configured in Settings.".to_string());
    };

    let mut builder = app
        .updater_builder()
        .endpoints(vec![endpoint])
        .map_err(|e| format!("Failed to configure updater endpoint: {e}"))?;

    if let Some(pk) = pubkey_opt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        builder = builder.pubkey(pk.to_string());
    }

    let updater = builder
        .build()
        .map_err(|e| format!("Updater initialization failed: {e}"))?;

    let Some(update) = updater
        .check()
        .await
        .map_err(|e| format!("Failed to fetch update manifest: {e}"))?
    else {
        return Ok("Already up to date.".to_string());
    };

    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| format!("Failed to download and install update: {e}"))?;

    app.restart();
}
