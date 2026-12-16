use std::collections::{BTreeMap, HashSet};
use std::fs;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use chrono::{DateTime, Utc};
use rusqlite::params;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::config::{default_model_for_provider, load_config, normalize_provider, AppConfigFile};
use crate::db::DbState;
use crate::metrics::{
    calculate_net_pnl, calculate_r_multiple, compute_dashboard_metrics, get_trade_effective_date,
    parse_json_string_array, round2,
};
use crate::models::{CoachReview, Trade, TradeAiReview};
use crate::queries::{
    query_accounts, query_coach_reviews, query_filtered_trades, query_trade_detail,
    CoachReviewPublic, TradeFilterParams, TradeWithRelations,
};
use crate::storage::StoragePaths;

pub const FALLBACK_GEMINI_MODELS: &[&str] = &[
    "gemini-3.7-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash",
    "gemini-3.1-flash-lite",
    "gemini-3.5-flash-lite",
    "gemini-2.5-flash-lite",
];

const QUICK_SETUP_TAGS: &[&str] = &[
    "Breakout",
    "Pullback",
    "Reversal",
    "Trend",
    "Gap",
    "Range",
    "Support",
    "Resistance",
];

const QUICK_MISTAKE_TAGS: &[&str] = &[
    "FOMO",
    "Revenge",
    "Oversized",
    "Early exit",
    "No stop",
    "Chased",
    "Hesitated",
];

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiReviewOutput {
    pub grade: String,
    pub score: i64,
    pub structure_read: String,
    pub entry_quality: String,
    pub playbook_alignment: String,
    pub before_after_narrative: String,
    pub actionable_takeaway: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TagSuggestOutput {
    pub tags: Vec<String>,
    pub mistakes: Vec<String>,
    pub emotion_tag: Option<String>,
    pub self_setup_grade: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuggestTagsInput {
    pub symbol: Option<String>,
    pub side: Option<String>,
    pub gross_pnl: Option<f64>,
    pub planned_risk: Option<f64>,
    pub setup_name: Option<String>,
    pub notes: Option<String>,
    pub file_path: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoachReviewOutput {
    pub mindset_score: i64,
    pub emotional_diagnosis: String,
    pub behavioral_leaks: Vec<String>,
    pub strengths: Vec<String>,
    pub action_plan: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateCoachInput {
    pub account_id: String,
    pub period_type: String,  // "DAILY" | "WEEKLY"
    pub period_start: String, // YYYY-MM-DD
    pub period_end: String,   // YYYY-MM-DD
    pub model: Option<String>,
}

fn require_api_key(cfg: &AppConfigFile) -> Result<String, String> {
    cfg.api_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| {
            "MISSING_API_KEY: API key is not configured in Settings.".to_string()
        })
}

fn build_candidate_models(requested: Option<&str>, configured: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for m in requested
        .into_iter()
        .chain(std::iter::once(configured))
        .chain(FALLBACK_GEMINI_MODELS.iter().copied())
    {
        let trimmed = m.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            out.push(trimmed.to_string());
        }
    }
    out
}

fn mime_from_path(path: &std::path::Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        _ => "image/png",
    }
}

fn read_upload_inline_part(paths: &StoragePaths, public_path: &str) -> Result<Value, String> {
    let resolved = paths
        .resolve_upload_path(public_path)
        .map_err(|e| e.to_string())?;
    let bytes = fs::read(&resolved).map_err(|e| format!("Failed to read snapshot: {e}"))?;
    let mime = mime_from_path(&resolved);
    let b64 = BASE64.encode(&bytes);
    Ok(json!({
        "inlineData": {
            "mimeType": mime,
            "data": b64
        }
    }))
}

fn format_hold_duration(opened_at: &str, closed_at: Option<&str>) -> String {
    let Some(close_str) = closed_at else {
        return "Open / Unknown".to_string();
    };
    let Ok(start) = DateTime::parse_from_rfc3339(opened_at) else {
        return "Unknown".to_string();
    };
    let Ok(end) = DateTime::parse_from_rfc3339(close_str) else {
        return "Unknown".to_string();
    };
    let secs = (end.timestamp() - start.timestamp()).max(0);
    let hours = secs / 3600;
    let mins = (secs % 3600) / 60;
    let rem_secs = secs % 60;
    if hours > 0 {
        format!("{}h {}m", hours, mins)
    } else if mins > 0 {
        format!("{}m {}s", mins, rem_secs)
    } else {
        format!("{}s", rem_secs)
    }
}

fn extract_gemini_text(body: &Value) -> Result<&str, String> {
    body.pointer("/candidates/0/content/parts/0/text")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Gemini returned an empty or unexpected payload: {}", body))
}

fn strip_json_fences(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```json") {
        if let Some(inner) = rest.strip_suffix("```") {
            return inner.trim();
        }
    }
    if let Some(rest) = trimmed.strip_prefix("```") {
        if let Some(inner) = rest.strip_suffix("```") {
            return inner.trim();
        }
    }
    trimmed
}

fn build_openai_content_parts(parts: &[Value]) -> Vec<Value> {
    let mut out = Vec::new();
    for p in parts {
        if let Some(text) = p.get("text").and_then(|v| v.as_str()) {
            out.push(json!({ "type": "text", "text": text }));
        } else if let Some(inline) = p.get("inlineData") {
            let mime = inline
                .get("mimeType")
                .and_then(|v| v.as_str())
                .unwrap_or("image/png");
            if let Some(data) = inline.get("data").and_then(|v| v.as_str()) {
                out.push(json!({
                    "type": "image_url",
                    "image_url": {
                        "url": format!("data:{};base64,{}", mime, data)
                    }
                }));
            }
        }
    }
    out
}

fn build_anthropic_content_parts(parts: &[Value]) -> Vec<Value> {
    let mut out = Vec::new();
    for p in parts {
        if let Some(text) = p.get("text").and_then(|v| v.as_str()) {
            out.push(json!({ "type": "text", "text": text }));
        } else if let Some(inline) = p.get("inlineData") {
            let mime = inline
                .get("mimeType")
                .and_then(|v| v.as_str())
                .unwrap_or("image/png");
            if let Some(data) = inline.get("data").and_then(|v| v.as_str()) {
                out.push(json!({
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": mime,
                        "data": data
                    }
                }));
            }
        }
    }
    out
}

fn build_schema_system_prompt(response_schema: &Value) -> String {
    let schema_str = serde_json::to_string(response_schema).unwrap_or_default();
    format!(
        "You are an expert trading performance analyst. Respond ONLY with a single valid JSON object (no markdown fences, no commentary) strictly matching this JSON schema:\n{}",
        schema_str
    )
}

async fn call_gemini_structured<T: DeserializeOwned>(
    api_key: &str,
    configured_model: &str,
    requested_model: Option<&str>,
    parts: &[Value],
    response_schema: &Value,
) -> Result<(String, T), String> {
    let candidates = build_candidate_models(requested_model, configured_model);
    let client = reqwest::Client::new();

    let mut last_error = String::from("All Gemini models are currently unavailable.");

    for model in candidates {
        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
            model
        );
        let payload = json!({
            "contents": [{ "parts": parts }],
            "generationConfig": {
                "responseMimeType": "application/json",
                "responseSchema": response_schema
            }
        });

        let resp = match client
            .post(&url)
            .header("x-goog-api-key", api_key)
            .json(&payload)
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                last_error = format!("HTTP error on {}: {}", model, e);
                continue;
            }
        };

        let status = resp.status().as_u16();
        let body: Value = resp
            .json()
            .await
            .map_err(|e| format!("Failed to parse Gemini JSON response: {e}"))?;

        if matches!(status, 404 | 429 | 500 | 503) {
            last_error = format!("Model {} unavailable (HTTP {}): {}", model, status, body);
            continue;
        }

        if status < 200 || status >= 300 {
            return Err(format!("Gemini API error (HTTP {}): {}", status, body));
        }

        let raw_text = extract_gemini_text(&body)?;
        let parsed: T = serde_json::from_str(strip_json_fences(raw_text))
            .map_err(|e| format!("Failed to decode Gemini structured output: {e}"))?;
        return Ok((model, parsed));
    }

    Err(last_error)
}

async fn call_openai_compatible_structured<T: DeserializeOwned>(
    api_key: &str,
    base_url: &str,
    model: &str,
    parts: &[Value],
    response_schema: &Value,
    use_json_object_format: bool,
) -> Result<(String, T), String> {
    let trimmed_base = base_url.trim().trim_end_matches('/');
    let url = if trimmed_base.ends_with("/chat/completions") {
        trimmed_base.to_string()
    } else {
        format!("{}/chat/completions", trimmed_base)
    };

    let system_prompt = build_schema_system_prompt(response_schema);
    let content = build_openai_content_parts(parts);
    let mut payload = json!({
        "model": model,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": content }
        ],
        "temperature": 0.2
    });

    if use_json_object_format {
        payload["response_format"] = json!({ "type": "json_object" });
    }

    let client = reqwest::Client::new();
    let resp = client
        .post(&url)
        .bearer_auth(api_key)
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("HTTP error calling {}: {}", url, e))?;

    let status = resp.status().as_u16();
    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse AI JSON response: {e}"))?;

    if status < 200 || status >= 300 {
        return Err(format!("AI API error (HTTP {}): {}", status, body));
    }

    let raw_text = body
        .pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("AI provider returned an empty or unexpected payload: {}", body))?;

    let cleaned = strip_json_fences(raw_text);
    let parsed: T = serde_json::from_str(cleaned)
        .map_err(|e| format!("Failed to decode AI structured output: {e}. Raw: {cleaned}"))?;
    Ok((model.to_string(), parsed))
}

async fn call_anthropic_structured<T: DeserializeOwned>(
    api_key: &str,
    model: &str,
    parts: &[Value],
    response_schema: &Value,
) -> Result<(String, T), String> {
    let url = "https://api.anthropic.com/v1/messages";
    let system_prompt = build_schema_system_prompt(response_schema);
    let content = build_anthropic_content_parts(parts);

    let payload = json!({
        "model": model,
        "max_tokens": 2048,
        "system": system_prompt,
        "messages": [
            { "role": "user", "content": content }
        ],
        "temperature": 0.2
    });

    let client = reqwest::Client::new();
    let resp = client
        .post(url)
        .header("x-api-key", api_key)
        .header("anthropic-version", "2023-06-01")
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("HTTP error calling Anthropic: {}", e))?;

    let status = resp.status().as_u16();
    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse Anthropic JSON response: {e}"))?;

    if status < 200 || status >= 300 {
        return Err(format!("Anthropic API error (HTTP {}): {}", status, body));
    }

    let raw_text = body
        .pointer("/content/0/text")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Anthropic returned an empty or unexpected payload: {}", body))?;

    let cleaned = strip_json_fences(raw_text);
    let parsed: T = serde_json::from_str(cleaned)
        .map_err(|e| format!("Failed to decode Anthropic structured output: {e}. Raw: {cleaned}"))?;
    Ok((model.to_string(), parsed))
}

async fn call_ai_structured<T: DeserializeOwned>(
    cfg: &AppConfigFile,
    requested_model: Option<&str>,
    parts: Vec<Value>,
    response_schema: Value,
) -> Result<(String, T), String> {
    let api_key = require_api_key(cfg)?;
    let provider = normalize_provider(&cfg.provider);
    let model = requested_model
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            let m = cfg.model.trim();
            if m.is_empty() {
                default_model_for_provider(&provider).to_string()
            } else {
                m.to_string()
            }
        });

    match provider.as_str() {
        "openai" => {
            call_openai_compatible_structured(
                &api_key,
                "https://api.openai.com/v1",
                &model,
                &parts,
                &response_schema,
                true,
            )
            .await
        }
        "anthropic" => {
            call_anthropic_structured(&api_key, &model, &parts, &response_schema).await
        }
        "openai_compatible" => {
            let base_url = cfg
                .base_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "Missing Base URL for OpenAI-Compatible provider. Configure Base URL in Settings."
                        .to_string()
                })?;
            call_openai_compatible_structured(
                &api_key,
                base_url,
                &model,
                &parts,
                &response_schema,
                false,
            )
            .await
        }
        _ => {
            call_gemini_structured(&api_key, &model, requested_model, &parts, &response_schema).await
        }
    }
}

fn build_trade_analysis_parts(
    paths: &StoragePaths,
    detail: &TradeWithRelations,
) -> Result<Vec<Value>, String> {
    let t = &detail.trade;
    let has_snapshots = !detail.snapshots.is_empty();
    let net_pnl = calculate_net_pnl(t.gross_pnl, t.fees);
    let r_mult = calculate_r_multiple(net_pnl, t.planned_risk);
    let hold_time = format_hold_duration(&t.opened_at, t.closed_at.as_deref());
    let trade_tags = parse_json_string_array(t.tags.as_deref());
    let trade_mistakes = parse_json_string_array(t.mistakes.as_deref());

    let mut lines = vec![
        "You are an institutional trading performance coach auditing a completed trade.".to_string(),
        if has_snapshots {
            "Evaluate the chart snapshots objectively against the trader's execution metrics, playbook rules, and discipline flags.".to_string()
        } else {
            "NO chart screenshots were attached to this trade (e.g., broker CSV import or quantitative log). Perform a rigorous quantitative & behavioral audit using ONLY the execution fills, hold time, risk/R metrics, playbook rules, emotion tag, notes, and discipline flags provided below. Do NOT invent or assume any visual chart patterns, indicators, or candle formations.".to_string()
        },
        String::new(),
        "TRADE METRICS:".to_string(),
        format!("- Symbol: {}", t.symbol),
        format!("- Side: {}", t.side),
        format!(
            "- Contract Type: {}{}",
            t.contract_type.as_deref().unwrap_or("Unspecified"),
            t.dte.map(|d| format!(" ({}DTE)", d)).unwrap_or_default()
        ),
        format!("- Opened: {}", t.opened_at),
        format!("- Closed: {}", t.closed_at.as_deref().unwrap_or("N/A")),
        format!("- Hold Time: {}", hold_time),
        format!(
            "- Gross P&L: ${:.2} | Fees: ${:.2} | Net P&L: ${:.2}",
            t.gross_pnl, t.fees, net_pnl
        ),
        format!(
            "- Planned Risk (1R): {}",
            t.planned_risk
                .map(|r| format!("${:.2}", r))
                .unwrap_or_else(|| "Not recorded".to_string())
        ),
        format!(
            "- Actual R-Multiple: {}",
            r_mult
                .map(|r| format!("{:.2}R", r))
                .unwrap_or_else(|| "N/A".to_string())
        ),
        format!(
            "- Self Setup Grade: {}",
            t.self_setup_grade.as_deref().unwrap_or("Not graded")
        ),
        format!(
            "- Emotion Tag: {}",
            t.emotion_tag.as_deref().unwrap_or("Not recorded")
        ),
        format!(
            "- Setup Tags: {}",
            if trade_tags.is_empty() {
                "None".to_string()
            } else {
                trade_tags.join(", ")
            }
        ),
        format!(
            "- Declared Mistakes: {}",
            if trade_mistakes.is_empty() {
                "None".to_string()
            } else {
                trade_mistakes.join(", ")
            }
        ),
        format!("- Trader Notes: {}", t.notes.as_deref().unwrap_or("None")),
    ];

    if let Some(ref setup) = detail.setup {
        let rules = parse_json_string_array(setup.rules.as_deref());
        lines.push(String::new());
        lines.push(format!("ASSIGNED PLAYBOOK SETUP: {}", setup.name));
        lines.push(format!(
            "- Target R: {}",
            setup
                .target_r
                .map(|r| format!("{}R", r))
                .unwrap_or_else(|| "N/A".to_string())
        ));
        lines.push(format!(
            "- Session Window: {}",
            setup.session_window.as_deref().unwrap_or("N/A")
        ));
        lines.push(format!(
            "- Checklist Rules: {}",
            if rules.is_empty() {
                "None specified".to_string()
            } else {
                rules.join(" | ")
            }
        ));
    } else {
        lines.push(String::new());
        lines.push("ASSIGNED PLAYBOOK SETUP: None (Unassigned)".to_string());
    }

    if !detail.flags.is_empty() {
        lines.push(String::new());
        lines.push("DISCIPLINE FLAGS TRIGGERED:".to_string());
        for f in &detail.flags {
            lines.push(format!("- [{}] {}: {}", f.severity, f.code, f.message));
        }
    } else {
        lines.push(String::new());
        lines.push("DISCIPLINE FLAGS TRIGGERED: None".to_string());
    }

    if !detail.fills.is_empty() {
        lines.push(String::new());
        lines.push("EXECUTION FILLS:".to_string());
        for fi in &detail.fills {
            lines.push(format!(
                "- {}: {} {} @ ${} (comm ${:.2})",
                fi.executed_at, fi.side, fi.quantity, fi.price, fi.commission
            ));
        }
    }

    lines.push(String::new());
    lines.push("GRADING RUBRIC:".to_string());
    lines.push("- Grade A (90-100): Clean execution, strong risk/R management, aligned with playbook rules, no risk/discipline breaches.".to_string());
    lines.push("- Grade B (75-89): Solid setup and execution with minor timing or management flaws.".to_string());
    lines.push("- Grade C (60-74): Mediocre execution, chasing, missing planned risk, or partial rule drift.".to_string());
    lines.push("- Grade D (40-59): Poor position management, late entry, or discipline warning.".to_string());
    lines.push("- Grade F (0-39): Severe discipline breach (risk breach, revenge trade, oversizing) or random entry.".to_string());
    lines.push(if has_snapshots {
        "Keep each field concise, specific to the charts, and directly actionable.".to_string()
    } else {
        "Since no images were provided: use 'structureRead' to evaluate position management & execution sequencing (scaling in/out, averaging behavior, hold time, and session window alignment), and use 'entryQuality' to evaluate sizing, fill execution efficiency, and risk-reward discipline. Keep every field concise and strictly grounded in the provided data.".to_string()
    });

    let mut parts = vec![json!({ "text": lines.join("\n") })];
    for (idx, snap) in detail.snapshots.iter().enumerate() {
        parts.push(json!({
            "text": format!("[Snapshot #{} — Stage: {}, Timeframe: {}]", idx + 1, snap.stage, snap.timeframe)
        }));
        parts.push(read_upload_inline_part(paths, &snap.file_path)?);
    }

    Ok(parts)
}

fn build_coach_prompt(
    period_type: &str,
    period_start: &str,
    period_end: &str,
    trades: &[TradeWithRelations],
    initial_balance: f64,
) -> (f64, String) {
    let mut sorted: Vec<&TradeWithRelations> = trades.iter().collect();
    sorted.sort_by(|a, b| a.trade.opened_at.cmp(&b.trade.opened_at));

    let raw_trades: Vec<Trade> = sorted.iter().map(|tw| tw.trade.clone()).collect();
    let metrics = compute_dashboard_metrics(&raw_trades, initial_balance);

    let mut cur_win = 0usize;
    let mut max_win = 0usize;
    let mut cur_loss = 0usize;
    let mut max_loss = 0usize;
    let mut risk_recorded = 0usize;
    let mut emotion_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut tag_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut mistake_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut flag_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut contract_stats: BTreeMap<String, (usize, f64)> = BTreeMap::new();

    for tw in &sorted {
        let t = &tw.trade;
        let net = calculate_net_pnl(t.gross_pnl, t.fees);
        if net > 0.0 {
            cur_win += 1;
            cur_loss = 0;
            max_win = max_win.max(cur_win);
        } else if net < 0.0 {
            cur_loss += 1;
            cur_win = 0;
            max_loss = max_loss.max(cur_loss);
        }

        if t.planned_risk.map(|r| r > 0.0).unwrap_or(false) {
            risk_recorded += 1;
        }
        if let Some(ref em) = t.emotion_tag {
            *emotion_counts.entry(em.clone()).or_insert(0) += 1;
        }
        for tag in parse_json_string_array(t.tags.as_deref()) {
            *tag_counts.entry(tag).or_insert(0) += 1;
        }
        for m in parse_json_string_array(t.mistakes.as_deref()) {
            *mistake_counts.entry(m).or_insert(0) += 1;
        }
        let ctype = t
            .contract_type
            .clone()
            .unwrap_or_else(|| "UNSPECIFIED".to_string());
        let entry = contract_stats.entry(ctype).or_insert((0, 0.0));
        entry.0 += 1;
        entry.1 = round2(entry.1 + net);

        for fl in &tw.flags {
            let key = format!("[{}] {}", fl.severity, fl.code);
            *flag_counts.entry(key).or_insert(0) += 1;
        }
    }

    let risk_pct = if sorted.is_empty() {
        0.0
    } else {
        (risk_recorded as f64 / sorted.len() as f64) * 100.0
    };

    let mut timeline_lines = Vec::new();
    for (idx, tw) in sorted.iter().enumerate() {
        let t = &tw.trade;
        let net = calculate_net_pnl(t.gross_pnl, t.fees);
        let r_mult = calculate_r_multiple(net, t.planned_risk);
        let hold = format_hold_duration(&t.opened_at, t.closed_at.as_deref());

        let gap_info = if idx == 0 {
            "First trade of period".to_string()
        } else {
            let prev_end = get_trade_effective_date(&sorted[idx - 1].trade);
            match (
                DateTime::parse_from_rfc3339(prev_end),
                DateTime::parse_from_rfc3339(&t.opened_at),
            ) {
                (Ok(p), Ok(c)) => {
                    let mins = (c.timestamp() - p.timestamp()) / 60;
                    if mins >= 0 {
                        format!("+{}m after prev close", mins)
                    } else {
                        format!("Overlapped prev trade ({}m)", mins)
                    }
                }
                _ => "Unknown gap".to_string(),
            }
        };

        let flags_str = if tw.flags.is_empty() {
            "None".to_string()
        } else {
            tw.flags
                .iter()
                .map(|f| format!("{}:{}", f.severity, f.code))
                .collect::<Vec<_>>()
                .join(", ")
        };
        let ai_grade = tw
            .ai_review
            .as_ref()
            .map(|r| format!("{} ({}/100)", r.grade, r.score))
            .unwrap_or_else(|| "N/A".to_string());
        let tags_str = {
            let v = parse_json_string_array(t.tags.as_deref());
            if v.is_empty() { "None".to_string() } else { v.join(", ") }
        };
        let mistakes_str = {
            let v = parse_json_string_array(t.mistakes.as_deref());
            if v.is_empty() { "None".to_string() } else { v.join(", ") }
        };
        let contract_label = t
            .contract_type
            .as_deref()
            .map(|ct| {
                format!(
                    " ({}{})",
                    ct,
                    t.dte.map(|d| format!(" {}DTE", d)).unwrap_or_default()
                )
            })
            .unwrap_or_default();

        timeline_lines.push(format!(
            "#{} | {} {}{} | Opened: {} ({}) | Hold: {} | Net: ${:.2} | R: {} | Setup: {} | SelfGrade: {} | Emotion: {} | Tags: {} | Mistakes: {} | Flags: {} | AI Grade: {} | Notes: {}",
            idx + 1,
            t.symbol,
            t.side,
            contract_label,
            t.opened_at,
            gap_info,
            hold,
            net,
            r_mult.map(|r| format!("{:.2}R", r)).unwrap_or_else(|| "N/A".to_string()),
            tw.setup.as_ref().map(|s| s.name.as_str()).unwrap_or("Unassigned"),
            t.self_setup_grade.as_deref().unwrap_or("Untagged"),
            t.emotion_tag.as_deref().unwrap_or("Untagged"),
            tags_str,
            mistakes_str,
            flags_str,
            ai_grade,
            t.notes.as_deref().unwrap_or("None")
        ));
    }

    let fmt_map = |m: &BTreeMap<String, usize>, empty: &str| -> String {
        if m.is_empty() {
            empty.to_string()
        } else {
            m.iter()
                .map(|(k, v)| format!("{}×{}", k, v))
                .collect::<Vec<_>>()
                .join(", ")
        }
    };

    let contract_summary = if contract_stats.is_empty() {
        "None".to_string()
    } else {
        contract_stats
            .iter()
            .map(|(k, (cnt, pnl))| format!("{}×{} (${:.2})", k, cnt, pnl))
            .collect::<Vec<_>>()
            .join(", ")
    };

    let mut prompt_lines = vec![
        "You are an elite trading performance psychologist and risk coach.".to_string(),
        format!(
            "Analyze the trader's {} session ({} to {}) using ONLY the quantitative execution timeline, intervals, risk compliance, emotions, discipline flags, and notes below.",
            period_type, period_start, period_end
        ),
        String::new(),
        "PERIOD SUMMARY:".to_string(),
        format!(
            "- Trades: {} ({}W / {}L / {}BE)",
            metrics.trade_count, metrics.win_count, metrics.loss_count, metrics.breakeven_count
        ),
        format!(
            "- Net P&L: ${:.2} | Win Rate: {:.1}% | Profit Factor: {} | Avg R: {}",
            metrics.net_pnl,
            metrics.win_rate,
            metrics
                .profit_factor
                .map(|pf| format!("{:.2}", pf))
                .unwrap_or_else(|| "N/A".to_string()),
            metrics
                .avg_r
                .map(|r| format!("{:.2}R", r))
                .unwrap_or_else(|| "N/A".to_string())
        ),
        format!(
            "- Max Win Streak: {} | Max Loss Streak: {}",
            max_win, max_loss
        ),
        format!(
            "- Planned Risk Compliance: {:.1}% ({}/{} trades)",
            risk_pct,
            risk_recorded,
            sorted.len()
        ),
        format!("- Contract Type Breakdown: {}", contract_summary),
        format!("- Emotion Tags: {}", fmt_map(&emotion_counts, "None recorded")),
        format!("- Setup & Context Tags: {}", fmt_map(&tag_counts, "None recorded")),
        format!("- Declared Mistakes: {}", fmt_map(&mistake_counts, "None declared")),
        format!(
            "- Discipline Flags Summary: {}",
            fmt_map(&flag_counts, "None triggered")
        ),
        String::new(),
        "CHRONOLOGICAL TRADE TIMELINE:".to_string(),
    ];
    prompt_lines.extend(timeline_lines);
    prompt_lines.push(String::new());
    prompt_lines.push("COACHING INSTRUCTIONS:".to_string());
    prompt_lines.push("- mindsetScore (0-100): Score emotional control, pacing, risk adherence, and discipline (do NOT just reward lucky P&L if discipline was poor).".to_string());
    prompt_lines.push("- emotionalDiagnosis: Concise 2-3 sentence psychological diagnosis synthesizing how the trader handled wins, losses, intervals between trades, declared emotions, mistakes, and risk.".to_string());
    prompt_lines.push("- behavioralLeaks: 2-4 concrete, data-backed behavioral leaks (explicitly cross-reference declared mistakes, setup tags, self-grades, CALL vs PUT directional bias if relevant, discipline flags, intervals, and emotion patterns).".to_string());
    prompt_lines.push("- strengths: 2-4 concrete execution/psychological strengths observed in this period (including well-executed setup tags and positive emotional states).".to_string());
    prompt_lines.push("- actionPlan: 2-4 specific, rules-based action items for the next session addressing the top mistakes and leaks.".to_string());

    (metrics.net_pnl, prompt_lines.join("\n"))
}

#[tauri::command]
pub async fn analyze_trade(
    paths: State<'_, StoragePaths>,
    db: State<'_, DbState>,
    trade_id: String,
    model: Option<String>,
) -> Result<TradeAiReview, String> {
    let cfg = load_config(&paths.config_path)?;
    let (detail, parts) = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        let detail = query_trade_detail(&conn, &trade_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Trade not found.".to_string())?;
        let parts = build_trade_analysis_parts(&paths, &detail)?;
        (detail, parts)
    };

    let schema = json!({
        "type": "OBJECT",
        "properties": {
            "grade": { "type": "STRING", "enum": ["A", "B", "C", "D", "F"] },
            "score": { "type": "INTEGER" },
            "structureRead": { "type": "STRING" },
            "entryQuality": { "type": "STRING" },
            "playbookAlignment": { "type": "STRING" },
            "beforeAfterNarrative": { "type": "STRING" },
            "actionableTakeaway": { "type": "STRING" }
        },
        "required": [
            "grade",
            "score",
            "structureRead",
            "entryQuality",
            "playbookAlignment",
            "beforeAfterNarrative",
            "actionableTakeaway"
        ]
    });

    let (used_model, output) =
        call_ai_structured::<AiReviewOutput>(&cfg, model.as_deref(), parts, schema).await?;

    let now = Utc::now().to_rfc3339();
    let review = TradeAiReview {
        id: format!("air_{}", &Uuid::new_v4().to_string()[..12]),
        trade_id: detail.trade.id.clone(),
        model: used_model,
        grade: output.grade,
        score: output.score.clamp(0, 100),
        structure_read: output.structure_read,
        entry_quality: output.entry_quality,
        playbook_alignment: output.playbook_alignment,
        before_after_narrative: output.before_after_narrative,
        actionable_takeaway: output.actionable_takeaway,
        snapshot_count: detail.snapshots.len() as i64,
        created_at: now,
    };

    {
        let mut conn = db.0.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM trade_ai_reviews WHERE trade_id = ?1",
            params![review.trade_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO trade_ai_reviews (
                id, trade_id, model, grade, score, structure_read, entry_quality,
                playbook_alignment, before_after_narrative, actionable_takeaway, snapshot_count, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                review.id,
                review.trade_id,
                review.model,
                review.grade,
                review.score,
                review.structure_read,
                review.entry_quality,
                review.playbook_alignment,
                review.before_after_narrative,
                review.actionable_takeaway,
                review.snapshot_count,
                review.created_at
            ],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
    }

    Ok(review)
}

#[tauri::command]
pub async fn suggest_tags(
    paths: State<'_, StoragePaths>,
    input: SuggestTagsInput,
) -> Result<TagSuggestOutput, String> {
    let cfg = load_config(&paths.config_path)?;
    let prompt = format!(
        "Suggest concise trading journal tags for this trade using the available metadata{}.\nPrefer standard labels when applicable:\n- Setup tags pool: {}\n- Mistake tags pool: {}\n\nTRADE CONTEXT:\n- Symbol: {}\n- Side: {}\n- Gross P&L: {}\n- Planned Risk: {}\n- Playbook Setup: {}\n- Notes: {}\n\nReturn up to 4 relevant setup/context tags, up to 3 mistakes (only if evidence of an error exists, otherwise empty array), plus optional emotionTag and selfSetupGrade if clearly supported.",
        if input.file_path.is_some() { " and the attached chart screenshot" } else { "" },
        QUICK_SETUP_TAGS.join(", "),
        QUICK_MISTAKE_TAGS.join(", "),
        input.symbol.as_deref().unwrap_or("Unknown"),
        input.side.as_deref().unwrap_or("Unknown"),
        input.gross_pnl.map(|v| format!("${:.2}", v)).unwrap_or_else(|| "N/A".to_string()),
        input.planned_risk.map(|v| format!("${:.2}", v)).unwrap_or_else(|| "N/A".to_string()),
        input.setup_name.as_deref().unwrap_or("None"),
        input.notes.as_deref().unwrap_or("None")
    );

    let mut parts = vec![json!({ "text": prompt })];
    if let Some(ref fp) = input.file_path {
        if fp.starts_with("/uploads/") {
            parts.push(read_upload_inline_part(&paths, fp)?);
        }
    }

    let schema = json!({
        "type": "OBJECT",
        "properties": {
            "tags": { "type": "ARRAY", "items": { "type": "STRING" } },
            "mistakes": { "type": "ARRAY", "items": { "type": "STRING" } },
            "emotionTag": {
                "type": "STRING",
                "enum": ["CALM", "FOCUSED", "NERVOUS", "RUSHED", "FOMO", "REVENGE", "HESITANT", "IMPATIENT", "OVERCONFIDENT"],
                "nullable": true
            },
            "selfSetupGrade": {
                "type": "STRING",
                "enum": ["EXCELLENT", "GOOD", "AVERAGE", "POOR", "BAD"],
                "nullable": true
            }
        },
        "required": ["tags", "mistakes", "emotionTag", "selfSetupGrade"]
    });

    let (_, out) = call_ai_structured::<TagSuggestOutput>(&cfg, None, parts, schema).await?;
    Ok(out)
}

#[tauri::command]
pub async fn generate_coach_review(
    paths: State<'_, StoragePaths>,
    db: State<'_, DbState>,
    input: GenerateCoachInput,
) -> Result<CoachReviewPublic, String> {
    if input.period_type != "DAILY" && input.period_type != "WEEKLY" {
        return Err("periodType must be DAILY or WEEKLY.".to_string());
    }

    let cfg = load_config(&paths.config_path)?;
    let (trade_count, net_pnl_snapshot, prompt) = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        let accounts = query_accounts(&conn).map_err(|e| e.to_string())?;
        let account = accounts
            .into_iter()
            .find(|a| a.id == input.account_id)
            .ok_or_else(|| "Selected account not found.".to_string())?;

        let period_trades = query_filtered_trades(
            &conn,
            &TradeFilterParams {
                account_id: Some(input.account_id.clone()),
                from: Some(input.period_start.clone()),
                to: Some(input.period_end.clone()),
                ..Default::default()
            },
        )
        .map_err(|e| e.to_string())?;

        if period_trades.is_empty() {
            return Err(format!(
                "NO_TRADES: No trades found between {} and {} for this account.",
                input.period_start, input.period_end
            ));
        }

        let (net_pnl, prompt) = build_coach_prompt(
            &input.period_type,
            &input.period_start,
            &input.period_end,
            &period_trades,
            account.initial_balance,
        );
        (period_trades.len() as i64, net_pnl, prompt)
    };

    let schema = json!({
        "type": "OBJECT",
        "properties": {
            "mindsetScore": { "type": "INTEGER" },
            "emotionalDiagnosis": { "type": "STRING" },
            "behavioralLeaks": { "type": "ARRAY", "items": { "type": "STRING" } },
            "strengths": { "type": "ARRAY", "items": { "type": "STRING" } },
            "actionPlan": { "type": "ARRAY", "items": { "type": "STRING" } }
        },
        "required": [
            "mindsetScore",
            "emotionalDiagnosis",
            "behavioralLeaks",
            "strengths",
            "actionPlan"
        ]
    });

    let (used_model, output) = call_ai_structured::<CoachReviewOutput>(
        &cfg,
        input.model.as_deref(),
        vec![json!({ "text": prompt })],
        schema,
    )
    .await?;

    let now = Utc::now().to_rfc3339();
    let leaks_json = serde_json::to_string(&output.behavioral_leaks).map_err(|e| e.to_string())?;
    let strengths_json = serde_json::to_string(&output.strengths).map_err(|e| e.to_string())?;
    let plan_json = serde_json::to_string(&output.action_plan).map_err(|e| e.to_string())?;

    let record = CoachReview {
        id: format!("cch_{}", &Uuid::new_v4().to_string()[..12]),
        account_id: input.account_id,
        period_type: input.period_type,
        period_start: input.period_start,
        period_end: input.period_end,
        mindset_score: output.mindset_score.clamp(0, 100),
        emotional_diagnosis: output.emotional_diagnosis,
        behavioral_leaks: leaks_json,
        strengths: strengths_json,
        action_plan: plan_json,
        trade_count,
        net_pnl_snapshot,
        model: used_model,
        created_at: now,
    };

    {
        let mut conn = db.0.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM coach_reviews
             WHERE account_id = ?1 AND period_type = ?2 AND period_start = ?3 AND period_end = ?4",
            params![
                record.account_id,
                record.period_type,
                record.period_start,
                record.period_end
            ],
        )
        .map_err(|e| e.to_string())?;

        tx.execute(
            "INSERT INTO coach_reviews (
                id, account_id, period_type, period_start, period_end, mindset_score,
                emotional_diagnosis, behavioral_leaks, strengths, action_plan,
                trade_count, net_pnl_snapshot, model, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
            params![
                record.id,
                record.account_id,
                record.period_type,
                record.period_start,
                record.period_end,
                record.mindset_score,
                record.emotional_diagnosis,
                record.behavioral_leaks,
                record.strengths,
                record.action_plan,
                record.trade_count,
                record.net_pnl_snapshot,
                record.model,
                record.created_at
            ],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
    }

    Ok(CoachReviewPublic::from(record))
}

#[tauri::command]
pub fn list_coach_reviews(
    db: State<'_, DbState>,
    account_id: Option<String>,
    period_type: Option<String>,
) -> Result<Vec<CoachReviewPublic>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    query_coach_reviews(&conn, account_id.as_deref(), period_type.as_deref())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_api_key_returns_explicit_code() {
        let cfg = AppConfigFile::default();
        let err = require_api_key(&cfg).unwrap_err();
        assert!(err.starts_with("MISSING_API_KEY"));
    }

    #[test]
    fn candidate_models_deduplicates_and_preserves_order() {
        let list = build_candidate_models(Some("gemini-3.6-flash"), "gemini-3.7-flash");
        assert_eq!(list[0], "gemini-3.6-flash");
        assert_eq!(list[1], "gemini-3.7-flash");
        assert_eq!(
            list.iter().filter(|m| m.as_str() == "gemini-3.6-flash").count(),
            1
        );
    }
}
