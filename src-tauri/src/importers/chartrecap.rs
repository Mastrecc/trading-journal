use std::collections::{HashMap, HashSet};
use chrono::{DateTime, NaiveDate, NaiveDateTime, Utc};
use serde::Serialize;

use crate::importers::{parse_csv_rows, sha256_hex, AssetType};
use crate::metrics::{calculate_net_pnl, infer_dte_from_symbol, round2};
use crate::models::PlaybookSetup;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartRecapParsedTrade {
    pub import_hash: String,
    pub symbol: String,
    pub asset_type: AssetType,
    pub contract_type: String,
    pub dte: Option<i64>,
    pub side: String,
    pub opened_at: String,
    pub closed_at: Option<String>,
    pub gross_pnl: f64,
    pub fees: f64,
    pub net_pnl: f64,
    pub entry_price: Option<f64>,
    pub exit_price: Option<f64>,
    pub quantity: Option<f64>,
    pub planned_risk: Option<f64>,
    pub setup_id: Option<String>,
    pub setup_name: Option<String>,
    pub tags: Vec<String>,
    pub mistakes: Vec<String>,
    pub self_setup_grade: Option<String>,
    pub emotion_tag: Option<String>,
    pub notes: Option<String>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartRecapParseResult {
    pub section_found: String,
    pub total_fills: usize,
    pub closed_trades: Vec<ChartRecapParsedTrade>,
}

fn normalize_header(h: &str) -> String {
    h.trim()
        .to_ascii_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .replace('_', " ")
        .replace('&', "and")
}

fn find_col(headers: &[String], aliases: &[&str]) -> Option<usize> {
    let norm: Vec<String> = headers.iter().map(|h| normalize_header(h)).collect();
    for alias in aliases {
        let target = normalize_header(alias);
        if let Some(idx) = norm.iter().position(|h| h == &target) {
            return Some(idx);
        }
    }
    None
}

fn parse_num_strict(raw: Option<&str>) -> Option<f64> {
    let s = raw?.trim();
    let cleaned: String = s
        .chars()
        .filter(|c| !matches!(c, '$' | ',' | ' ' | '%'))
        .collect();
    if cleaned.is_empty() || cleaned == "--" || cleaned == "-" || cleaned.eq_ignore_ascii_case("N/A") {
        return None;
    }
    cleaned.parse::<f64>().ok().filter(|n| n.is_finite())
}

fn parse_flexible_date(date_raw: Option<&str>, time_raw: Option<&str>) -> Option<String> {
    let d = date_raw.unwrap_or("").trim();
    let t = time_raw.unwrap_or("").trim();
    if d.is_empty() && t.is_empty() {
        return None;
    }

    let combined = if !t.is_empty() && !d.contains(':') {
        format!("{} {}", d, t)
    } else {
        d.to_string()
    };

    for fmt in [
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%m/%d/%y %H:%M:%S",
        "%m/%d/%Y %H:%M:%S",
        "%m/%d/%y %H:%M",
        "%m/%d/%Y %H:%M",
    ] {
        if let Ok(ndt) = NaiveDateTime::parse_from_str(&combined, fmt) {
            return Some(DateTime::<Utc>::from_naive_utc_and_offset(ndt, Utc).to_rfc3339());
        }
    }

    for date_fmt in ["%Y-%m-%d", "%m/%d/%y", "%m/%d/%Y"] {
        if let Ok(nd) = NaiveDate::parse_from_str(&combined, date_fmt) {
            let ndt = nd.and_hms_opt(12, 0, 0)?;
            return Some(DateTime::<Utc>::from_naive_utc_and_offset(ndt, Utc).to_rfc3339());
        }
    }

    DateTime::parse_from_rfc3339(&combined)
        .ok()
        .map(|dt| dt.with_timezone(&Utc).to_rfc3339())
}

fn detect_asset_and_contract(symbol: &str, raw_asset: Option<&str>) -> (AssetType, String) {
    let asset_upper = raw_asset.unwrap_or("").to_ascii_uppercase();
    let sym_upper = symbol.to_ascii_uppercase();

    let is_opt = asset_upper.contains("OPT")
        || asset_upper == "CALL"
        || asset_upper == "PUT"
        || sym_upper.ends_with('C') && sym_upper.contains(' ')
        || sym_upper.ends_with('P') && sym_upper.contains(' ')
        || sym_upper.contains("CALL")
        || sym_upper.contains("PUT");

    if is_opt {
        let c_type = if asset_upper == "PUT" || sym_upper.ends_with('P') || sym_upper.contains("PUT") {
            "PUT"
        } else {
            "CALL"
        };
        (AssetType::Option, c_type.to_string())
    } else {
        (AssetType::Stock, "STOCK".to_string())
    }
}

fn split_multi(raw: Option<&str>) -> Vec<String> {
    raw.unwrap_or("")
        .split([',', ';', '|'])
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn normalize_mistake(raw: &str) -> String {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.contains("fomo") {
        "FOMO".to_string()
    } else if lower.contains("revenge") {
        "Revenge".to_string()
    } else if lower.contains("oversiz") {
        "Oversized".to_string()
    } else if lower.contains("early") {
        "Early exit".to_string()
    } else if lower.contains("no stop") || lower.contains("without stop") {
        "No stop".to_string()
    } else if lower.contains("chas") {
        "Chased".to_string()
    } else if lower.contains("hesit") {
        "Hesitated".to_string()
    } else {
        raw.trim().to_string()
    }
}

fn normalize_grade(raw: Option<&str>) -> Option<String> {
    let upper = raw?.trim().to_ascii_uppercase();
    match upper.as_str() {
        "EXCELLENT" | "A+" | "A" => Some("EXCELLENT".to_string()),
        "GOOD" | "B+" | "B" => Some("GOOD".to_string()),
        "AVERAGE" | "C+" | "C" => Some("AVERAGE".to_string()),
        "POOR" | "D" => Some("POOR".to_string()),
        "BAD" | "F" => Some("BAD".to_string()),
        _ => None,
    }
}

fn normalize_emotion(raw: Option<&str>) -> Option<String> {
    let upper = raw?.trim().to_ascii_uppercase().replace(' ', "_");
    match upper.as_str() {
        "CALM" | "FOCUSED" | "NERVOUS" | "RUSHED" | "FOMO" | "REVENGE" | "HESITANT"
        | "IMPATIENT" | "OVERCONFIDENT" => Some(upper),
        s if s.contains("ANXIOUS") => Some("NERVOUS".to_string()),
        s if s.contains("TILT") => Some("REVENGE".to_string()),
        _ => None,
    }
}

pub fn is_chartrecap_headers(headers: &[String]) -> bool {
    let has_sym = find_col(headers, &["Symbol", "Ticker", "Instrument"]).is_some();
    let has_side = find_col(headers, &["Side", "Direction", "Type", "Action"]).is_some();
    let has_pnl = find_col(
        headers,
        &[
            "Net P&L",
            "Net PnL",
            "P&L",
            "PnL",
            "Gross P&L",
            "Gross PnL",
            "Entry Price",
        ],
    )
    .is_some();
    has_sym && has_side && has_pnl
}

pub fn parse_chartrecap_csv(
    raw_csv: &str,
    account_id: &str,
    existing_setups: &[PlaybookSetup],
) -> Result<ChartRecapParseResult, String> {
    let rows: Vec<Vec<String>> = parse_csv_rows(raw_csv)
        .into_iter()
        .filter(|r| r.iter().any(|c| !c.is_empty()))
        .collect();

    if rows.len() < 2 {
        return Err("ChartRecap CSV is empty or has no data rows.".to_string());
    }

    let Some(header_idx) = rows.iter().position(|r| is_chartrecap_headers(r)) else {
        return Err(
            "Could not detect ChartRecap / closed-trade columns (Symbol, Side/Direction, Net P&L or Entry Price)."
                .to_string(),
        );
    };

    let headers = &rows[header_idx];
    let c = |aliases: &[&str]| find_col(headers, aliases);

    let sym_c = c(&["Symbol", "Ticker", "Instrument"]).unwrap();
    let side_c = c(&["Side", "Direction", "Type", "Action"]).unwrap();
    let asset_c = c(&["Asset Type", "Asset", "Instrument Type"]);
    let entry_d_c = c(&["Entry Date", "Opened At", "Open Date", "Date", "Entry Time"]);
    let entry_t_c = c(&["Entry Time", "Open Time", "Time"]);
    let exit_d_c = c(&["Exit Date", "Closed At", "Close Date", "Exit Time"]);
    let exit_t_c = c(&["Exit Time", "Close Time"]);

    let net_c = c(&["Net P&L", "Net PnL", "P&L", "PnL", "Profit"]);
    let gross_c = c(&["Gross P&L", "Gross PnL", "Gross Profit"]);
    let fees_c = c(&["Fees", "Fee", "Commissions", "Commission"]);
    let risk_c = c(&["Planned Risk", "Initial Risk", "Risk", "1R"]);

    let ep_c = c(&["Entry Price", "Avg Entry", "Open Price"]);
    let xp_c = c(&["Exit Price", "Avg Exit", "Close Price"]);
    let qty_c = c(&["Quantity", "Qty", "Contracts", "Shares", "Size"]);

    let setup_c = c(&["Setup", "Playbook", "Playbook Setup", "Strategy"]);
    let tags_c = c(&["Tags", "Tag"]);
    let mistakes_c = c(&["Mistakes", "Mistake", "Errors"]);
    let grade_c = c(&["Setup Grade", "Grade", "Self Grade"]);
    let emotion_c = c(&["Emotional State", "Emotion", "Mindset"]);
    let notes_c = c(&["Notes", "Note", "Thesis", "Review", "Comments"]);

    let setup_by_name: HashMap<String, &PlaybookSetup> = existing_setups
        .iter()
        .map(|s| (s.name.trim().to_ascii_lowercase(), s))
        .collect();

    let mut closed_trades = Vec::new();

    for r in rows.iter().skip(header_idx + 1) {
        let symbol = r.get(sym_c).map(|s| s.trim().to_ascii_uppercase()).unwrap_or_default();
        if symbol.is_empty() {
            continue;
        }

        let raw_side = r.get(side_c).map(|s| s.trim().to_ascii_uppercase()).unwrap_or_default();
        let side = match raw_side.as_str() {
            "LONG" | "BUY" | "BOT" => "LONG",
            "SHORT" | "SELL" | "SOLD" => "SHORT",
            _ => continue,
        };

        let (asset_type, contract_type) = detect_asset_and_contract(
            &symbol,
            asset_c.and_then(|idx| r.get(idx)).map(String::as_str),
        );
        let multiplier = if asset_type == AssetType::Option { 100.0 } else { 1.0 };

        let opened_at = parse_flexible_date(
            entry_d_c.and_then(|idx| r.get(idx)).map(String::as_str),
            entry_t_c
                .filter(|&idx| Some(idx) != entry_d_c)
                .and_then(|idx| r.get(idx))
                .map(String::as_str),
        )
        .unwrap_or_else(|| Utc::now().to_rfc3339());

        let closed_at = exit_d_c.and_then(|idx| {
            parse_flexible_date(
                r.get(idx).map(String::as_str),
                exit_t_c
                    .filter(|&t_idx| Some(t_idx) != exit_d_c)
                    .and_then(|t_idx| r.get(t_idx))
                    .map(String::as_str),
            )
        });

        let fees = fees_c
            .and_then(|idx| parse_num_strict(r.get(idx).map(String::as_str)))
            .unwrap_or(0.0)
            .abs();
        let raw_gross = gross_c.and_then(|idx| parse_num_strict(r.get(idx).map(String::as_str)));
        let raw_net = net_c.and_then(|idx| parse_num_strict(r.get(idx).map(String::as_str)));
        let ep = ep_c.and_then(|idx| parse_num_strict(r.get(idx).map(String::as_str)));
        let xp = xp_c.and_then(|idx| parse_num_strict(r.get(idx).map(String::as_str)));
        let qty = qty_c
            .and_then(|idx| parse_num_strict(r.get(idx).map(String::as_str)))
            .map(|v| v.abs())
            .filter(|&v| v > 0.0);

        let gross_pnl = if let Some(g) = raw_gross {
            round2(g)
        } else if let Some(n) = raw_net {
            round2(n + fees)
        } else if let (Some(e), Some(x), Some(q)) = (ep, xp, qty) {
            let diff = if side == "LONG" { x - e } else { e - x };
            round2(diff * q * multiplier)
        } else {
            continue;
        };

        let net_pnl = calculate_net_pnl(gross_pnl, fees);
        let planned_risk = risk_c
            .and_then(|idx| parse_num_strict(r.get(idx).map(String::as_str)))
            .filter(|&v| v > 0.0)
            .map(round2);

        let mut tags = split_multi(tags_c.and_then(|idx| r.get(idx)).map(String::as_str));
        let mistakes: Vec<String> = split_multi(mistakes_c.and_then(|idx| r.get(idx)).map(String::as_str))
            .into_iter()
            .map(|m| normalize_mistake(&m))
            .collect();

        let mut setup_id = None;
        let mut setup_name = None;
        if let Some(raw_setup) = setup_c.and_then(|idx| r.get(idx)).map(|s| s.trim()).filter(|s| !s.is_empty()) {
            if let Some(matched) = setup_by_name.get(&raw_setup.to_ascii_lowercase()) {
                setup_id = Some(matched.id.clone());
                setup_name = Some(matched.name.clone());
            } else if !tags.iter().any(|t| t == raw_setup) {
                tags.push(raw_setup.to_string());
            }
        }

        let unique_tags: Vec<String> = {
            let mut seen = HashSet::new();
            tags.into_iter().filter(|t| seen.insert(t.clone())).collect()
        };
        let unique_mistakes: Vec<String> = {
            let mut seen = HashSet::new();
            mistakes.into_iter().filter(|m| seen.insert(m.clone())).collect()
        };

        let dte = if asset_type == AssetType::Option {
            infer_dte_from_symbol(&symbol, &opened_at)
        } else {
            None
        };

        let import_hash = sha256_hex(&format!(
            "{}|chartrecap|{}|{}|{}|{}|{:.2}",
            account_id,
            symbol,
            side,
            opened_at,
            closed_at.as_deref().unwrap_or(""),
            net_pnl
        ));

        closed_trades.push(ChartRecapParsedTrade {
            import_hash,
            symbol,
            asset_type,
            contract_type,
            dte,
            side: side.to_string(),
            opened_at,
            closed_at,
            gross_pnl,
            fees,
            net_pnl,
            entry_price: ep.map(round2),
            exit_price: xp.map(round2),
            quantity: qty,
            planned_risk,
            setup_id,
            setup_name,
            tags: unique_tags,
            mistakes: unique_mistakes,
            self_setup_grade: normalize_grade(grade_c.and_then(|idx| r.get(idx)).map(String::as_str)),
            emotion_tag: normalize_emotion(emotion_c.and_then(|idx| r.get(idx)).map(String::as_str)),
            notes: notes_c
                .and_then(|idx| r.get(idx))
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            status: "CLOSED".to_string(),
        });
    }

    Ok(ChartRecapParseResult {
        section_found: "ChartRecap CSV".to_string(),
        total_fills: closed_trades.len(),
        closed_trades,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_chartrecap_with_setup_matching_and_qualitative_tags() {
        let csv = "\
Symbol,Side,Asset Type,Entry Date,Exit Date,Net P&L,Fees,Planned Risk,Setup,Tags,Mistakes,Setup Grade,Emotional State,Notes
SPY 18DEC26 590C,LONG,OPTION,2026-12-15 09:35:00,2026-12-15 10:05:00,317.40,2.60,100,ORB Breakout,\"Breakout, Trend\",,Excellent,Focused,Clean 5m ORB
NVDA,SHORT,STOCK,12/15/26 10:30:00,12/15/26 10:45:00,-125.00,1.00,100,Custom Scalp,\"Pullback; Resistance\",\"FOMO, chased\",Poor,Nervous,Chased breakdown
";
        let setups = vec![PlaybookSetup {
            id: "stp_orb".to_string(),
            name: "ORB Breakout".to_string(),
            description: None,
            color: "#38bdf8".to_string(),
            rules: None,
            target_r: Some(2.0),
            session_window: None,
            created_at: None,
        }];

        let res = parse_chartrecap_csv(csv, "acc_default", &setups).unwrap();
        assert_eq!(res.closed_trades.len(), 2);

        let t1 = &res.closed_trades[0];
        assert_eq!(t1.gross_pnl, 320.0);
        assert_eq!(t1.net_pnl, 317.4);
        assert_eq!(t1.setup_id.as_deref(), Some("stp_orb"));
        assert_eq!(t1.self_setup_grade.as_deref(), Some("EXCELLENT"));
        assert_eq!(t1.emotion_tag.as_deref(), Some("FOCUSED"));

        let t2 = &res.closed_trades[1];
        assert_eq!(t2.setup_id, None);
        assert!(t2.tags.contains(&"Custom Scalp".to_string()));
        assert_eq!(t2.mistakes, vec!["FOMO", "Chased"]);
    }
}
