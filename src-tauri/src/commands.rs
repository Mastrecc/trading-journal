use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;
use chrono::Utc;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::db::DbState;
use crate::discipline::{
    compute_discipline_pulse, sync_discipline_flags_for_days, DisciplinePulseSummary,
};
use crate::importers::{
    chartrecap::parse_chartrecap_csv, detect_csv_format, ibkr::parse_ibkr_csv,
    tastytrade::parse_tastytrade_csv, thinkorswim::parse_thinkorswim_csv, ImportSourceFormat,
};
use crate::metrics::{
    build_daily_pnl_map, build_equity_curve, build_weekly_pnl_summaries, compute_dashboard_metrics,
    compute_setup_breakdown, get_trade_date_key, infer_dte_from_symbol, round2,
};
use crate::models::{
    Account, DailyPnlSummary, DashboardMetrics, DisciplineFlag, EquityCurvePoint, PlaybookSetup,
    SetupPerformanceRow, Trade, WeeklyPnlSummary,
};
use crate::queries::{
    query_accounts, query_filtered_trades, query_playbooks, query_trade_detail, TradeFilterParams,
    TradeWithRelations,
};
use crate::storage::{SavedUpload, StoragePaths};

// ────────────────────────────── Accounts ──────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateAccountInput {
    pub name: String,
    pub broker: Option<String>,
    pub account_type: Option<String>,
    pub initial_balance: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAccountInput {
    pub id: String,
    pub name: String,
    pub broker: Option<String>,
    pub account_type: Option<String>,
    pub initial_balance: Option<f64>,
}

fn normalize_account_type(raw: Option<&str>) -> String {
    match raw.map(|s| s.trim().to_ascii_uppercase()).as_deref() {
        Some("OPTIONS") => "OPTIONS".to_string(),
        Some("STOCKS") => "STOCKS".to_string(),
        Some("SIM") | Some("PAPER") | Some("SIMULATED") => "SIM".to_string(),
        _ => "GENERAL".to_string(),
    }
}

#[tauri::command]
pub fn list_accounts(db: State<'_, DbState>) -> Result<Vec<Account>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    query_accounts(&conn).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn create_account(
    db: State<'_, DbState>,
    input: CreateAccountInput,
) -> Result<Account, String> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err("Account name is required.".to_string());
    }
    let broker = input
        .broker
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("thinkorswim")
        .to_string();
    let account_type = normalize_account_type(input.account_type.as_deref());
    let initial_balance = input.initial_balance.unwrap_or(10000.0).max(0.0);
    let now = Utc::now().to_rfc3339();
    let account = Account {
        id: format!("acc_{}", &Uuid::new_v4().to_string()[..8]),
        name,
        broker,
        account_type,
        initial_balance,
        created_at: now,
    };

    let conn = db.0.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO accounts (id, name, broker, account_type, initial_balance, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            account.id,
            account.name,
            account.broker,
            account.account_type,
            account.initial_balance,
            account.created_at
        ],
    )
    .map_err(|e| e.to_string())?;

    Ok(account)
}

#[tauri::command]
pub fn update_account(
    db: State<'_, DbState>,
    input: UpdateAccountInput,
) -> Result<Account, String> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err("Account name is required.".to_string());
    }
    let broker = input
        .broker
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("thinkorswim")
        .to_string();
    let account_type = normalize_account_type(input.account_type.as_deref());
    let initial_balance = input.initial_balance.unwrap_or(10000.0).max(0.0);

    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let affected = conn
        .execute(
            "UPDATE accounts SET name = ?1, broker = ?2, account_type = ?3, initial_balance = ?4 WHERE id = ?5",
            params![name, broker, account_type, initial_balance, input.id],
        )
        .map_err(|e| e.to_string())?;

    if affected == 0 {
        return Err("Account not found.".to_string());
    }

    let updated = query_accounts(&conn)
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|a| a.id == input.id)
        .ok_or_else(|| "Account not found after update.".to_string())?;
    Ok(updated)
}

#[tauri::command]
pub fn delete_account(db: State<'_, DbState>, id: String) -> Result<bool, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let total: i64 = conn
        .query_row("SELECT COUNT(*) FROM accounts", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if total <= 1 {
        return Err("Cannot delete the last remaining account.".to_string());
    }

    let affected = conn
        .execute("DELETE FROM accounts WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(affected > 0)
}

// ────────────────────────────── Playbooks ──────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertPlaybookInput {
    pub id: Option<String>,
    pub name: String,
    pub description: Option<String>,
    pub color: Option<String>,
    pub rules: Option<Vec<String>>,
    pub target_r: Option<f64>,
    pub session_window: Option<String>,
}

#[tauri::command]
pub fn list_playbooks(db: State<'_, DbState>) -> Result<Vec<PlaybookSetup>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    query_playbooks(&conn).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn upsert_playbook(
    db: State<'_, DbState>,
    input: UpsertPlaybookInput,
) -> Result<PlaybookSetup, String> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err("Setup name is required.".to_string());
    }
    let color = input
        .color
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("#38bdf8")
        .to_string();
    let rules_json = input
        .rules
        .filter(|r| !r.is_empty())
        .map(|r| serde_json::to_string(&r))
        .transpose()
        .map_err(|e| e.to_string())?;

    let conn = db.0.lock().map_err(|e| e.to_string())?;
    if let Some(existing_id) = input.id.filter(|s| !s.trim().is_empty()) {
        conn.execute(
            "UPDATE playbook_setups
             SET name = ?1, description = ?2, color = ?3, rules = ?4, target_r = ?5, session_window = ?6
             WHERE id = ?7",
            params![
                name,
                input.description,
                color,
                rules_json,
                input.target_r,
                input.session_window,
                existing_id
            ],
        )
        .map_err(|e| e.to_string())?;

        Ok(PlaybookSetup {
            id: existing_id,
            name,
            description: input.description,
            color,
            rules: rules_json,
            target_r: input.target_r,
            session_window: input.session_window,
            created_at: None,
        })
    } else {
        let now = Utc::now().to_rfc3339();
        let setup = PlaybookSetup {
            id: format!("stp_{}", &Uuid::new_v4().to_string()[..12]),
            name,
            description: input.description,
            color,
            rules: rules_json,
            target_r: input.target_r,
            session_window: input.session_window,
            created_at: Some(now),
        };
        conn.execute(
            "INSERT INTO playbook_setups (id, name, description, color, rules, target_r, session_window, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                setup.id,
                setup.name,
                setup.description,
                setup.color,
                setup.rules,
                setup.target_r,
                setup.session_window,
                setup.created_at
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(setup)
    }
}

#[tauri::command]
pub fn delete_playbook(db: State<'_, DbState>, id: String) -> Result<bool, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let changed = conn
        .execute("DELETE FROM playbook_setups WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(changed > 0)
}

// ────────────────────────────── Trades & Snapshots ──────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotInput {
    pub file_path: String,
    pub stage: Option<String>,
    pub timeframe: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateTradeInput {
    pub account_id: String,
    pub setup_id: Option<String>,
    pub symbol: String,
    pub side: String,
    pub contract_type: Option<String>,
    pub dte: Option<i64>,
    pub opened_at: String,
    pub closed_at: Option<String>,
    pub gross_pnl: f64,
    pub fees: Option<f64>,
    pub entry_price: Option<f64>,
    pub exit_price: Option<f64>,
    pub quantity: Option<f64>,
    pub planned_risk: Option<f64>,
    pub notes: Option<String>,
    pub tags: Option<Vec<String>>,
    pub mistakes: Option<Vec<String>>,
    pub self_setup_grade: Option<String>,
    pub emotion_tag: Option<String>,
    pub snapshots: Option<Vec<SnapshotInput>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTradeInput {
    pub id: String,
    pub account_id: Option<String>,
    pub setup_id: Option<String>,
    pub symbol: Option<String>,
    pub side: Option<String>,
    pub contract_type: Option<String>,
    pub dte: Option<i64>,
    pub opened_at: Option<String>,
    pub closed_at: Option<String>,
    pub gross_pnl: Option<f64>,
    pub fees: Option<f64>,
    pub entry_price: Option<f64>,
    pub exit_price: Option<f64>,
    pub quantity: Option<f64>,
    pub planned_risk: Option<f64>,
    pub notes: Option<String>,
    pub tags: Option<Vec<String>>,
    pub mistakes: Option<Vec<String>>,
    pub self_setup_grade: Option<String>,
    pub emotion_tag: Option<String>,
    pub snapshots: Option<Vec<SnapshotInput>>,
}

#[tauri::command]
pub fn list_trades(
    db: State<'_, DbState>,
    filters: Option<TradeFilterParams>,
) -> Result<Vec<TradeWithRelations>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    query_filtered_trades(&conn, &filters.unwrap_or_default()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_trade_detail(
    db: State<'_, DbState>,
    id: String,
) -> Result<TradeWithRelations, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    query_trade_detail(&conn, &id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Trade not found.".to_string())
}

#[tauri::command]
pub fn create_trade(
    db: State<'_, DbState>,
    input: CreateTradeInput,
) -> Result<TradeWithRelations, String> {
    let symbol = input.symbol.trim().to_ascii_uppercase();
    if symbol.is_empty() {
        return Err("Symbol is required.".to_string());
    }
    if input.side != "LONG" && input.side != "SHORT" {
        return Err("Side must be LONG or SHORT.".to_string());
    }

    let now = Utc::now().to_rfc3339();
    let trade_id = format!("trd_{}", &Uuid::new_v4().to_string()[..12]);
    let dte = input.dte.or_else(|| {
        if input.contract_type.as_deref() == Some("STOCK") {
            None
        } else {
            infer_dte_from_symbol(&symbol, &input.opened_at)
        }
    });

    let tags_json = input
        .tags
        .filter(|v| !v.is_empty())
        .map(|v| serde_json::to_string(&v))
        .transpose()
        .map_err(|e| e.to_string())?;
    let mistakes_json = input
        .mistakes
        .filter(|v| !v.is_empty())
        .map(|v| serde_json::to_string(&v))
        .transpose()
        .map_err(|e| e.to_string())?;

    let trade = Trade {
        id: trade_id.clone(),
        account_id: input.account_id,
        setup_id: input.setup_id.filter(|s| !s.is_empty()),
        symbol,
        side: input.side,
        contract_type: input.contract_type,
        dte,
        opened_at: input.opened_at,
        closed_at: input.closed_at.filter(|s| !s.is_empty()),
        gross_pnl: input.gross_pnl,
        fees: input.fees.unwrap_or(0.0).max(0.0),
        entry_price: input.entry_price,
        exit_price: input.exit_price,
        quantity: input.quantity,
        planned_risk: input.planned_risk.filter(|&r| r > 0.0),
        notes: input.notes.filter(|s| !s.trim().is_empty()),
        tags: tags_json,
        mistakes: mistakes_json,
        self_setup_grade: input.self_setup_grade,
        emotion_tag: input.emotion_tag,
        import_hash: None,
        created_at: now.clone(),
    };

    let mut conn = db.0.lock().map_err(|e| e.to_string())?;
    {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO trades (
                id, account_id, setup_id, symbol, side, contract_type, dte, opened_at, closed_at,
                gross_pnl, fees, entry_price, exit_price, quantity, planned_risk, notes,
                tags, mistakes, self_setup_grade, emotion_tag, import_hash, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22)",
            params![
                trade.id,
                trade.account_id,
                trade.setup_id,
                trade.symbol,
                trade.side,
                trade.contract_type,
                trade.dte,
                trade.opened_at,
                trade.closed_at,
                trade.gross_pnl,
                trade.fees,
                trade.entry_price,
                trade.exit_price,
                trade.quantity,
                trade.planned_risk,
                trade.notes,
                trade.tags,
                trade.mistakes,
                trade.self_setup_grade,
                trade.emotion_tag,
                trade.import_hash,
                trade.created_at
            ],
        )
        .map_err(|e| e.to_string())?;

        if let Some(snaps) = input.snapshots {
            for snap in snaps {
                if !snap.file_path.starts_with("/uploads/") {
                    return Err("Snapshot path must start with /uploads/".to_string());
                }
                tx.execute(
                    "INSERT INTO chart_snapshots (id, trade_id, file_path, stage, timeframe, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        format!("snp_{}", &Uuid::new_v4().to_string()[..12]),
                        trade.id,
                        snap.file_path,
                        snap.stage.unwrap_or_else(|| "ENTRY".to_string()),
                        snap.timeframe.unwrap_or_else(|| "5m".to_string()),
                        &now
                    ],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
    }

    let date_key = get_trade_date_key(&trade);
    sync_discipline_flags_for_days(&mut conn, &trade.account_id, &[date_key])
        .map_err(|e| e.to_string())?;

    query_trade_detail(&conn, &trade_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Failed to reload created trade.".to_string())
}

#[tauri::command]
pub fn update_trade(
    db: State<'_, DbState>,
    input: UpdateTradeInput,
) -> Result<TradeWithRelations, String> {
    let mut conn = db.0.lock().map_err(|e| e.to_string())?;
    let existing = query_trade_detail(&conn, &input.id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Trade not found.".to_string())?
        .trade;

    let symbol = input
        .symbol
        .map(|s| s.trim().to_ascii_uppercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| existing.symbol.clone());
    let side = input.side.unwrap_or_else(|| existing.side.clone());
    let account_id = input
        .account_id
        .unwrap_or_else(|| existing.account_id.clone());
    let setup_id = match input.setup_id {
        Some(s) if s.trim().is_empty() => None,
        Some(s) => Some(s),
        None => existing.setup_id.clone(),
    };
    let contract_type = input.contract_type.or_else(|| existing.contract_type.clone());
    let dte = input.dte.or(existing.dte);
    let opened_at = input.opened_at.unwrap_or_else(|| existing.opened_at.clone());
    let closed_at = input.closed_at.or_else(|| existing.closed_at.clone());
    let gross_pnl = input.gross_pnl.unwrap_or(existing.gross_pnl);
    let fees = input.fees.unwrap_or(existing.fees).max(0.0);
    let entry_price = input.entry_price.or(existing.entry_price);
    let exit_price = input.exit_price.or(existing.exit_price);
    let quantity = input.quantity.or(existing.quantity);
    let planned_risk = input.planned_risk.or(existing.planned_risk);
    let notes = input.notes.or_else(|| existing.notes.clone());
    let tags = match input.tags {
        Some(v) => {
            if v.is_empty() {
                None
            } else {
                Some(serde_json::to_string(&v).map_err(|e| e.to_string())?)
            }
        }
        None => existing.tags.clone(),
    };
    let mistakes = match input.mistakes {
        Some(v) => {
            if v.is_empty() {
                None
            } else {
                Some(serde_json::to_string(&v).map_err(|e| e.to_string())?)
            }
        }
        None => existing.mistakes.clone(),
    };
    let self_setup_grade = input
        .self_setup_grade
        .or_else(|| existing.self_setup_grade.clone());
    let emotion_tag = input.emotion_tag.or_else(|| existing.emotion_tag.clone());

    let now = Utc::now().to_rfc3339();
    {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE trades SET
                account_id = ?1, setup_id = ?2, symbol = ?3, side = ?4, contract_type = ?5,
                dte = ?6, opened_at = ?7, closed_at = ?8, gross_pnl = ?9, fees = ?10,
                entry_price = ?11, exit_price = ?12, quantity = ?13, planned_risk = ?14,
                notes = ?15, tags = ?16, mistakes = ?17, self_setup_grade = ?18, emotion_tag = ?19
             WHERE id = ?20",
            params![
                account_id,
                setup_id,
                symbol,
                side,
                contract_type,
                dte,
                opened_at,
                closed_at,
                gross_pnl,
                fees,
                entry_price,
                exit_price,
                quantity,
                planned_risk,
                notes,
                tags,
                mistakes,
                self_setup_grade,
                emotion_tag,
                input.id
            ],
        )
        .map_err(|e| e.to_string())?;

        if let Some(snaps) = input.snapshots {
            tx.execute(
                "DELETE FROM chart_snapshots WHERE trade_id = ?1",
                params![input.id],
            )
            .map_err(|e| e.to_string())?;
            for snap in snaps {
                if !snap.file_path.starts_with("/uploads/") {
                    return Err("Snapshot path must start with /uploads/".to_string());
                }
                tx.execute(
                    "INSERT INTO chart_snapshots (id, trade_id, file_path, stage, timeframe, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        format!("snp_{}", &Uuid::new_v4().to_string()[..12]),
                        input.id,
                        snap.file_path,
                        snap.stage.unwrap_or_else(|| "ENTRY".to_string()),
                        snap.timeframe.unwrap_or_else(|| "5m".to_string()),
                        &now
                    ],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
    }

    let old_date = get_trade_date_key(&existing);
    let new_date = closed_at
        .as_deref()
        .unwrap_or(&opened_at)
        .chars()
        .take(10)
        .collect::<String>();
    sync_discipline_flags_for_days(&mut conn, &existing.account_id, &[old_date, new_date.clone()])
        .map_err(|e| e.to_string())?;
    if account_id != existing.account_id {
        sync_discipline_flags_for_days(&mut conn, &account_id, &[new_date])
            .map_err(|e| e.to_string())?;
    }

    query_trade_detail(&conn, &input.id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Failed to reload updated trade.".to_string())
}

#[tauri::command]
pub fn delete_trade(
    paths: State<'_, StoragePaths>,
    db: State<'_, DbState>,
    id: String,
) -> Result<bool, String> {
    let mut conn = db.0.lock().map_err(|e| e.to_string())?;
    let detail = query_trade_detail(&conn, &id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Trade not found.".to_string())?;

    let date_key = get_trade_date_key(&detail.trade);
    let account_id = detail.trade.account_id.clone();
    let snap_paths: Vec<String> = detail
        .snapshots
        .iter()
        .map(|s| s.file_path.clone())
        .collect();

    conn.execute("DELETE FROM trades WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;

    sync_discipline_flags_for_days(&mut conn, &account_id, &[date_key])
        .map_err(|e| e.to_string())?;

    for sp in snap_paths {
        let _ = paths.delete_uploaded_file(&sp);
    }

    Ok(true)
}

#[tauri::command]
pub fn save_trade_snapshot(
    paths: State<'_, StoragePaths>,
    bytes: Vec<u8>,
    mime_type: String,
) -> Result<SavedUpload, String> {
    paths
        .save_uploaded_image(&bytes, &mime_type)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_trade_snapshot(
    paths: State<'_, StoragePaths>,
    db: State<'_, DbState>,
    snapshot_id: Option<String>,
    file_path: String,
) -> Result<bool, String> {
    if let Some(sid) = snapshot_id {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM chart_snapshots WHERE id = ?1", params![sid])
            .map_err(|e| e.to_string())?;
    }
    paths
        .delete_uploaded_file(&file_path)
        .map_err(|e| e.to_string())?;
    Ok(true)
}

// ────────────────────────────── Dashboard ──────────────────────────────

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardPayload {
    pub metrics: DashboardMetrics,
    pub discipline_pulse: DisciplinePulseSummary,
    pub equity_curve: Vec<EquityCurvePoint>,
    pub daily_map: BTreeMap<String, DailyPnlSummary>,
    pub weekly_summaries: Vec<WeeklyPnlSummary>,
    pub setup_breakdown: Vec<SetupPerformanceRow>,
    pub recent_trades: Vec<TradeWithRelations>,
}

#[tauri::command]
pub fn get_dashboard_data(
    db: State<'_, DbState>,
    account_id: Option<String>,
) -> Result<DashboardPayload, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let accounts = query_accounts(&conn).map_err(|e| e.to_string())?;
    let setups = query_playbooks(&conn).map_err(|e| e.to_string())?;

    let selected = account_id.as_deref().unwrap_or("all");
    let initial_balance = if selected == "all" {
        accounts.iter().map(|a| a.initial_balance).sum()
    } else {
        accounts
            .iter()
            .find(|a| a.id == selected)
            .map(|a| a.initial_balance)
            .unwrap_or(10000.0)
    };

    let trades_rel = query_filtered_trades(
        &conn,
        &TradeFilterParams {
            account_id: Some(selected.to_string()),
            ..Default::default()
        },
    )
    .map_err(|e| e.to_string())?;

    let raw_trades: Vec<Trade> = trades_rel.iter().map(|tw| tw.trade.clone()).collect();
    let metrics = compute_dashboard_metrics(&raw_trades, initial_balance);
    let equity_curve = build_equity_curve(&raw_trades, initial_balance);
    let daily_map = build_daily_pnl_map(&raw_trades);
    let weekly_summaries = build_weekly_pnl_summaries(&raw_trades);
    let setup_breakdown = compute_setup_breakdown(&setups, &raw_trades);

    let pairs: Vec<(&Trade, &[DisciplineFlag])> = trades_rel
        .iter()
        .map(|tw| (&tw.trade, tw.flags.as_slice()))
        .collect();
    let discipline_pulse = compute_discipline_pulse(&pairs);

    let recent_trades = trades_rel.into_iter().take(8).collect();

    Ok(DashboardPayload {
        metrics,
        discipline_pulse,
        equity_curve,
        daily_map,
        weekly_summaries,
        setup_breakdown,
        recent_trades,
    })
}

// ────────────────────────────── CSV Import ──────────────────────────────

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvPreviewTradeItem {
    pub import_hash: String,
    pub symbol: String,
    pub asset_type: String,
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
    pub setup_name: Option<String>,
    pub tags: Vec<String>,
    pub mistakes: Vec<String>,
    pub self_setup_grade: Option<String>,
    pub emotion_tag: Option<String>,
    pub notes: Option<String>,
    pub status: String, // "NEW" | "DUPLICATE" | "OPEN_INCOMPLETE"
    pub warnings: Vec<String>,
    pub fill_count: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvPreviewSummary {
    pub total_fills: usize,
    pub closed_trades: usize,
    pub new_trades: usize,
    pub duplicate_trades: usize,
    pub incomplete_positions: usize,
    pub estimated_net_pnl: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvPreviewResponse {
    pub source_format: ImportSourceFormat,
    pub section_found: String,
    pub summary: CsvPreviewSummary,
    pub trades: Vec<CsvPreviewTradeItem>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvCommitResponse {
    pub source_format: ImportSourceFormat,
    pub inserted_count: usize,
    pub skipped_duplicates: usize,
    pub skipped_incomplete: usize,
    pub trade_ids: Vec<String>,
}

fn load_existing_import_hashes(
    conn: &rusqlite::Connection,
    account_id: &str,
) -> Result<HashSet<String>, rusqlite::Error> {
    let mut stmt = conn.prepare(
        "SELECT import_hash FROM trades WHERE account_id = ?1 AND import_hash IS NOT NULL",
    )?;
    let set = stmt
        .query_map(params![account_id], |row| row.get::<_, String>(0))?
        .filter_map(Result::ok)
        .collect();
    Ok(set)
}

#[tauri::command]
pub fn preview_csv_import(
    db: State<'_, DbState>,
    csv_text: String,
    account_id: String,
) -> Result<CsvPreviewResponse, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let existing_hashes =
        load_existing_import_hashes(&conn, &account_id).map_err(|e| e.to_string())?;
    let format = detect_csv_format(&csv_text)?;

    match format {
        ImportSourceFormat::Thinkorswim
        | ImportSourceFormat::Ibkr
        | ImportSourceFormat::Tastytrade => {
            let parsed = match format {
                ImportSourceFormat::Thinkorswim => parse_thinkorswim_csv(&csv_text, &account_id)?,
                ImportSourceFormat::Ibkr => parse_ibkr_csv(&csv_text, &account_id)?,
                ImportSourceFormat::Tastytrade => parse_tastytrade_csv(&csv_text, &account_id)?,
                _ => unreachable!(),
            };
            let mut new_count = 0usize;
            let mut dup_count = 0usize;
            let mut est_net = 0.0;
            let mut items = Vec::new();

            for t in parsed.closed_trades {
                let is_dup = existing_hashes.contains(&t.import_hash);
                if is_dup {
                    dup_count += 1;
                } else {
                    new_count += 1;
                    est_net = round2(est_net + t.net_pnl);
                }
                items.push(CsvPreviewTradeItem {
                    import_hash: t.import_hash,
                    symbol: t.symbol,
                    asset_type: format!("{:?}", t.asset_type).to_ascii_uppercase(),
                    contract_type: t.contract_type,
                    dte: t.dte,
                    side: t.side,
                    opened_at: t.opened_at,
                    closed_at: t.closed_at,
                    gross_pnl: t.gross_pnl,
                    fees: t.fees,
                    net_pnl: t.net_pnl,
                    entry_price: t.entry_price,
                    exit_price: t.exit_price,
                    quantity: t.quantity,
                    planned_risk: None,
                    setup_name: None,
                    tags: Vec::new(),
                    mistakes: Vec::new(),
                    self_setup_grade: None,
                    emotion_tag: None,
                    notes: None,
                    status: if is_dup { "DUPLICATE" } else { "NEW" }.to_string(),
                    warnings: t.warnings,
                    fill_count: t.fills.len(),
                });
            }

            let inc_count = parsed.incomplete_positions.len();
            for t in parsed.incomplete_positions {
                items.push(CsvPreviewTradeItem {
                    import_hash: t.import_hash,
                    symbol: t.symbol,
                    asset_type: format!("{:?}", t.asset_type).to_ascii_uppercase(),
                    contract_type: t.contract_type,
                    dte: t.dte,
                    side: t.side,
                    opened_at: t.opened_at,
                    closed_at: t.closed_at,
                    gross_pnl: t.gross_pnl,
                    fees: t.fees,
                    net_pnl: t.net_pnl,
                    entry_price: t.entry_price,
                    exit_price: t.exit_price,
                    quantity: t.quantity,
                    planned_risk: None,
                    setup_name: None,
                    tags: Vec::new(),
                    mistakes: Vec::new(),
                    self_setup_grade: None,
                    emotion_tag: None,
                    notes: None,
                    status: "OPEN_INCOMPLETE".to_string(),
                    warnings: t.warnings,
                    fill_count: t.fills.len(),
                });
            }

            Ok(CsvPreviewResponse {
                source_format: format,
                section_found: parsed.section_found,
                summary: CsvPreviewSummary {
                    total_fills: parsed.total_fills,
                    closed_trades: new_count + dup_count,
                    new_trades: new_count,
                    duplicate_trades: dup_count,
                    incomplete_positions: inc_count,
                    estimated_net_pnl: est_net,
                },
                trades: items,
            })
        }
        ImportSourceFormat::Chartrecap => {
            let setups = query_playbooks(&conn).map_err(|e| e.to_string())?;
            let parsed = parse_chartrecap_csv(&csv_text, &account_id, &setups)?;
            let mut new_count = 0usize;
            let mut dup_count = 0usize;
            let mut est_net = 0.0;
            let mut items = Vec::new();

            for t in parsed.closed_trades {
                let is_dup = existing_hashes.contains(&t.import_hash);
                if is_dup {
                    dup_count += 1;
                } else {
                    new_count += 1;
                    est_net = round2(est_net + t.net_pnl);
                }
                items.push(CsvPreviewTradeItem {
                    import_hash: t.import_hash,
                    symbol: t.symbol,
                    asset_type: format!("{:?}", t.asset_type).to_ascii_uppercase(),
                    contract_type: t.contract_type,
                    dte: t.dte,
                    side: t.side,
                    opened_at: t.opened_at,
                    closed_at: t.closed_at,
                    gross_pnl: t.gross_pnl,
                    fees: t.fees,
                    net_pnl: t.net_pnl,
                    entry_price: t.entry_price,
                    exit_price: t.exit_price,
                    quantity: t.quantity,
                    planned_risk: t.planned_risk,
                    setup_name: t.setup_name,
                    tags: t.tags,
                    mistakes: t.mistakes,
                    self_setup_grade: t.self_setup_grade,
                    emotion_tag: t.emotion_tag,
                    notes: t.notes,
                    status: if is_dup { "DUPLICATE" } else { "NEW" }.to_string(),
                    warnings: Vec::new(),
                    fill_count: 0,
                });
            }

            Ok(CsvPreviewResponse {
                source_format: format,
                section_found: parsed.section_found,
                summary: CsvPreviewSummary {
                    total_fills: parsed.total_fills,
                    closed_trades: new_count + dup_count,
                    new_trades: new_count,
                    duplicate_trades: dup_count,
                    incomplete_positions: 0,
                    estimated_net_pnl: est_net,
                },
                trades: items,
            })
        }
    }
}

#[tauri::command]
pub fn commit_csv_import(
    db: State<'_, DbState>,
    csv_text: String,
    account_id: String,
    selected_hashes: Option<Vec<String>>,
) -> Result<CsvCommitResponse, String> {
    let mut conn = db.0.lock().map_err(|e| e.to_string())?;
    let format = detect_csv_format(&csv_text)?;
    let selected_set: Option<HashSet<String>> = selected_hashes.map(|v| v.into_iter().collect());
    let now = Utc::now().to_rfc3339();

    let mut inserted_ids = Vec::new();
    let mut skipped_duplicates = 0usize;
    let mut affected_dates = Vec::new();
    let skipped_incomplete;

    match format {
        ImportSourceFormat::Thinkorswim
        | ImportSourceFormat::Ibkr
        | ImportSourceFormat::Tastytrade => {
            let parsed = match format {
                ImportSourceFormat::Thinkorswim => parse_thinkorswim_csv(&csv_text, &account_id)?,
                ImportSourceFormat::Ibkr => parse_ibkr_csv(&csv_text, &account_id)?,
                ImportSourceFormat::Tastytrade => parse_tastytrade_csv(&csv_text, &account_id)?,
                _ => unreachable!(),
            };
            skipped_incomplete = parsed.incomplete_positions.len();
            let broker_label = match format {
                ImportSourceFormat::Ibkr => "IBKR",
                ImportSourceFormat::Tastytrade => "Tastytrade",
                _ => "TOS",
            };
            let mut existing =
                load_existing_import_hashes(&conn, &account_id).map_err(|e| e.to_string())?;

            let tx = conn.transaction().map_err(|e| e.to_string())?;
            for g in parsed.closed_trades {
                if existing.contains(&g.import_hash) {
                    skipped_duplicates += 1;
                    continue;
                }
                if let Some(ref sel) = selected_set {
                    if !sel.contains(&g.import_hash) {
                        continue;
                    }
                }

                let trade_id = format!("trd_{}", &Uuid::new_v4().to_string()[..12]);
                let notes = if g.warnings.is_empty() {
                    None
                } else {
                    Some(format!("[{} Import] {}", broker_label, g.warnings.join("; ")))
                };

                tx.execute(
                    "INSERT INTO trades (
                        id, account_id, setup_id, symbol, side, contract_type, dte, opened_at, closed_at,
                        gross_pnl, fees, entry_price, exit_price, quantity, planned_risk, notes,
                        tags, mistakes, self_setup_grade, emotion_tag, import_hash, created_at
                     ) VALUES (?1, ?2, NULL, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, NULL, ?14, NULL, NULL, NULL, NULL, ?15, ?16)",
                    params![
                        trade_id,
                        account_id,
                        g.symbol,
                        g.side,
                        g.contract_type,
                        g.dte,
                        g.opened_at,
                        g.closed_at,
                        g.gross_pnl,
                        g.fees,
                        g.entry_price,
                        g.exit_price,
                        g.quantity,
                        notes,
                        g.import_hash,
                        &now
                    ],
                )
                .map_err(|e| e.to_string())?;

                for f in g.fills {
                    tx.execute(
                        "INSERT INTO execution_fills (id, trade_id, executed_at, side, quantity, price, commission, fill_hash)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                        params![
                            format!("fil_{}", &Uuid::new_v4().to_string()[..12]),
                            trade_id,
                            f.executed_at,
                            f.side,
                            f.quantity,
                            f.price,
                            f.commission,
                            f.fill_hash
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                }

                let d_key = g
                    .closed_at
                    .as_deref()
                    .unwrap_or(&g.opened_at)
                    .chars()
                    .take(10)
                    .collect::<String>();
                affected_dates.push(d_key);
                existing.insert(g.import_hash);
                inserted_ids.push(trade_id);
            }
            tx.commit().map_err(|e| e.to_string())?;
        }
        ImportSourceFormat::Chartrecap => {
            skipped_incomplete = 0;
            let setups = query_playbooks(&conn).map_err(|e| e.to_string())?;
            let parsed = parse_chartrecap_csv(&csv_text, &account_id, &setups)?;
            let mut existing =
                load_existing_import_hashes(&conn, &account_id).map_err(|e| e.to_string())?;

            let tx = conn.transaction().map_err(|e| e.to_string())?;
            for g in parsed.closed_trades {
                if existing.contains(&g.import_hash) {
                    skipped_duplicates += 1;
                    continue;
                }
                if let Some(ref sel) = selected_set {
                    if !sel.contains(&g.import_hash) {
                        continue;
                    }
                }

                let trade_id = format!("trd_{}", &Uuid::new_v4().to_string()[..12]);
                let tags_json = if g.tags.is_empty() {
                    None
                } else {
                    Some(serde_json::to_string(&g.tags).map_err(|e| e.to_string())?)
                };
                let mistakes_json = if g.mistakes.is_empty() {
                    None
                } else {
                    Some(serde_json::to_string(&g.mistakes).map_err(|e| e.to_string())?)
                };

                tx.execute(
                    "INSERT INTO trades (
                        id, account_id, setup_id, symbol, side, contract_type, dte, opened_at, closed_at,
                        gross_pnl, fees, entry_price, exit_price, quantity, planned_risk, notes,
                        tags, mistakes, self_setup_grade, emotion_tag, import_hash, created_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22)",
                    params![
                        trade_id,
                        account_id,
                        g.setup_id,
                        g.symbol,
                        g.side,
                        g.contract_type,
                        g.dte,
                        g.opened_at,
                        g.closed_at,
                        g.gross_pnl,
                        g.fees,
                        g.entry_price,
                        g.exit_price,
                        g.quantity,
                        g.planned_risk,
                        g.notes,
                        tags_json,
                        mistakes_json,
                        g.self_setup_grade,
                        g.emotion_tag,
                        g.import_hash,
                        &now
                    ],
                )
                .map_err(|e| e.to_string())?;

                let d_key = g
                    .closed_at
                    .as_deref()
                    .unwrap_or(&g.opened_at)
                    .chars()
                    .take(10)
                    .collect::<String>();
                affected_dates.push(d_key);
                existing.insert(g.import_hash);
                inserted_ids.push(trade_id);
            }
            tx.commit().map_err(|e| e.to_string())?;
        }
    }

    if !affected_dates.is_empty() {
        sync_discipline_flags_for_days(&mut conn, &account_id, &affected_dates)
            .map_err(|e| e.to_string())?;
    }

    Ok(CsvCommitResponse {
        source_format: format,
        inserted_count: inserted_ids.len(),
        skipped_duplicates,
        skipped_incomplete,
        trade_ids: inserted_ids,
    })
}

// ────────────────────────────── Backup ZIP ──────────────────────────────

#[tauri::command]
pub fn get_uploads_dir(paths: State<'_, StoragePaths>) -> String {
    paths.uploads_dir.to_string_lossy().to_string()
}

#[tauri::command]
pub fn create_backup_zip(
    paths: State<'_, StoragePaths>,
    db: State<'_, DbState>,
    dest_path: Option<String>,
) -> Result<String, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let dest = dest_path.filter(|s| !s.trim().is_empty()).map(PathBuf::from);
    let out = paths
        .create_wal_backup_zip(&conn, dest)
        .map_err(|e| e.to_string())?;
    Ok(out.to_string_lossy().to_string())
}
