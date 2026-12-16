use std::fs;
use std::path::Path;
use serde::{Deserialize, Serialize};
use tauri::State;
use crate::storage::StoragePaths;

pub const DEFAULT_PROVIDER: &str = "gemini";
pub const DEFAULT_GEMINI_MODEL: &str = "gemini-3.7-flash";
pub const DEFAULT_OPENAI_MODEL: &str = "gpt-4o-mini";
pub const DEFAULT_ANTHROPIC_MODEL: &str = "claude-sonnet-4-20250514";
pub const DEFAULT_COMPAT_MODEL: &str = "openai/gpt-4o-mini";

pub fn default_model_for_provider(provider: &str) -> &'static str {
    match normalize_provider(provider).as_str() {
        "openai" => DEFAULT_OPENAI_MODEL,
        "anthropic" => DEFAULT_ANTHROPIC_MODEL,
        "openai_compatible" => DEFAULT_COMPAT_MODEL,
        _ => DEFAULT_GEMINI_MODEL,
    }
}

pub fn normalize_provider(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "openai" => "openai".to_string(),
        "anthropic" | "claude" => "anthropic".to_string(),
        "openai_compatible" | "openai-compatible" | "compatible" | "custom" | "openrouter" => {
            "openai_compatible".to_string()
        }
        _ => "gemini".to_string(),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfigFile {
    #[serde(default = "default_provider")]
    pub provider: String,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default = "default_model")]
    pub model: String,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub updater_endpoint: Option<String>,
    #[serde(default)]
    pub updater_pubkey: Option<String>,
    // Legacy fields from v1 config.json (read-only migration)
    #[serde(default, skip_serializing)]
    pub gemini_api_key: Option<String>,
    #[serde(default, skip_serializing)]
    pub gemini_model: Option<String>,
}

fn default_provider() -> String {
    DEFAULT_PROVIDER.to_string()
}

fn default_model() -> String {
    DEFAULT_GEMINI_MODEL.to_string()
}

impl Default for AppConfigFile {
    fn default() -> Self {
        Self {
            provider: default_provider(),
            api_key: None,
            model: default_model(),
            base_url: None,
            updater_endpoint: None,
            updater_pubkey: None,
            gemini_api_key: None,
            gemini_model: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfigPublic {
    pub provider: String,
    pub has_api_key: bool,
    pub masked_api_key: Option<String>,
    pub model: String,
    pub base_url: Option<String>,
    pub updater_endpoint: Option<String>,
    pub updater_pubkey: Option<String>,
    pub gemini_model: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAppConfigInput {
    pub provider: Option<String>,
    #[serde(alias = "geminiApiKey")]
    pub api_key: Option<String>,
    #[serde(alias = "geminiModel")]
    pub model: Option<String>,
    pub base_url: Option<String>,
    pub updater_endpoint: Option<String>,
    pub updater_pubkey: Option<String>,
}

fn mask_key(key: &str) -> String {
    let trimmed = key.trim();
    if trimmed.len() <= 8 {
        return "••••••••".to_string();
    }
    let start = &trimmed[..4];
    let end = &trimmed[trimmed.len() - 4..];
    format!("{}••••{}", start, end)
}

pub fn ensure_config_exists(config_path: &Path) -> Result<AppConfigFile, String> {
    if !config_path.exists() {
        let cfg = AppConfigFile::default();
        let json = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
        fs::write(config_path, json).map_err(|e| e.to_string())?;
        return Ok(cfg);
    }
    load_config(config_path)
}

pub fn load_config(config_path: &Path) -> Result<AppConfigFile, String> {
    if !config_path.exists() {
        return Ok(AppConfigFile::default());
    }
    let raw = fs::read_to_string(config_path).map_err(|e| e.to_string())?;
    let mut parsed: AppConfigFile =
        serde_json::from_str(&raw).map_err(|e| format!("Invalid config.json: {e}"))?;

    parsed.provider = normalize_provider(&parsed.provider);

    if parsed.api_key.as_deref().map(str::trim).filter(|s| !s.is_empty()).is_none() {
        if let Some(legacy_key) = parsed.gemini_api_key.take() {
            let trimmed = legacy_key.trim().to_string();
            if !trimmed.is_empty() {
                parsed.api_key = Some(trimmed);
            }
        }
    }

    if parsed.model.trim().is_empty() {
        if let Some(legacy_model) = parsed.gemini_model.take() {
            if !legacy_model.trim().is_empty() {
                parsed.model = legacy_model.trim().to_string();
            }
        }
    }

    if parsed.model.trim().is_empty() {
        parsed.model = default_model_for_provider(&parsed.provider).to_string();
    }

    Ok(parsed)
}

pub fn save_config(config_path: &Path, cfg: &AppConfigFile) -> Result<(), String> {
    if let Some(parent) = config_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    fs::write(config_path, json).map_err(|e| e.to_string())
}

pub fn to_public_config(cfg: &AppConfigFile) -> AppConfigPublic {
    let valid_key = cfg
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    AppConfigPublic {
        provider: cfg.provider.clone(),
        has_api_key: valid_key.is_some(),
        masked_api_key: valid_key.map(mask_key),
        model: cfg.model.clone(),
        base_url: cfg.base_url.clone(),
        updater_endpoint: cfg.updater_endpoint.clone(),
        updater_pubkey: cfg.updater_pubkey.clone(),
        gemini_model: cfg.model.clone(),
    }
}

#[tauri::command]
pub fn get_app_config(paths: State<'_, StoragePaths>) -> Result<AppConfigPublic, String> {
    let cfg = ensure_config_exists(&paths.config_path)?;
    Ok(to_public_config(&cfg))
}

#[tauri::command]
pub fn save_app_config(
    paths: State<'_, StoragePaths>,
    input: SaveAppConfigInput,
) -> Result<AppConfigPublic, String> {
    let mut current = ensure_config_exists(&paths.config_path)?;

    if let Some(provider) = input.provider {
        current.provider = normalize_provider(&provider);
    }

    if let Some(key_opt) = input.api_key {
        let trimmed = key_opt.trim().to_string();
        current.api_key = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        };
    }

    if let Some(model) = input.model {
        let trimmed = model.trim().to_string();
        if !trimmed.is_empty() {
            current.model = trimmed;
        }
    }

    if let Some(base_url) = input.base_url {
        let trimmed = base_url.trim().trim_end_matches('/').to_string();
        current.base_url = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        };
    }

    if let Some(ep) = input.updater_endpoint {
        let trimmed = ep.trim().to_string();
        current.updater_endpoint = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        };
    }

    if let Some(pk) = input.updater_pubkey {
        let trimmed = pk.trim().to_string();
        current.updater_pubkey = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        };
    }

    save_config(&paths.config_path, &current)?;
    Ok(to_public_config(&current))
}
