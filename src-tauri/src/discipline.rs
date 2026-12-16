use std::collections::{HashMap, HashSet};
use chrono::{DateTime, Utc};
use rusqlite::{params, Connection};
use serde::Serialize;
use uuid::Uuid;

use crate::metrics::{calculate_net_pnl, get_trade_date_key, get_trade_effective_date, round1};
use crate::models::{DisciplineFlag, Trade};

pub const REVENGE_WINDOW_MINUTES: i64 = 15;
pub const OVERTRADING_DAY_THRESHOLD: usize = 6;
pub const OVERSIZING_MULTIPLIER: f64 = 1.5;
pub const OVERSIZING_MIN_HISTORY: usize = 3;
pub const RISK_BREACH_MULTIPLIER: f64 = 1.15;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EvaluatedFlag {
    pub code: &'static str,
    pub severity: &'static str,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisciplineCodeCount {
    pub code: String,
    pub count: usize,
    pub severity: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisciplinePulseSummary {
    pub total_trades: usize,
    pub clean_trade_count: usize,
    pub clean_trade_rate: f64,
    pub alert_count: usize,
    pub warn_count: usize,
    pub info_count: usize,
    pub top_codes: Vec<DisciplineCodeCount>,
}

pub fn evaluate_trade_discipline(
    trade: &Trade,
    same_day_trades: &[Trade],
    prior_account_planned_risks: &[f64],
) -> Vec<EvaluatedFlag> {
    let mut flags = Vec::new();
    let net_pnl = calculate_net_pnl(trade.gross_pnl, trade.fees);

    // 1. MISSING_PLANNED_RISK (INFO)
    if trade.planned_risk.map(|r| r <= 0.0).unwrap_or(true) {
        flags.push(EvaluatedFlag {
            code: "MISSING_PLANNED_RISK",
            severity: "INFO",
            message: "No planned risk (1R) recorded; R-multiple cannot be computed.".to_string(),
        });
    }

    // 2. MISSING_SETUP (INFO)
    if trade.setup_id.as_deref().map(str::is_empty).unwrap_or(true) {
        flags.push(EvaluatedFlag {
            code: "MISSING_SETUP",
            severity: "INFO",
            message: "Trade is not linked to a Playbook setup.".to_string(),
        });
    }

    // 3. RISK_BREACH (ALERT)
    if let Some(risk) = trade.planned_risk {
        if risk > 0.0 && net_pnl < 0.0 && net_pnl.abs() > risk * RISK_BREACH_MULTIPLIER {
            let r_loss = net_pnl.abs() / risk;
            flags.push(EvaluatedFlag {
                code: "RISK_BREACH",
                severity: "ALERT",
                message: format!(
                    "Loss (-{:.2}R) exceeded planned 1R risk (${:.2}) by more than 15%.",
                    r_loss, risk
                ),
            });
        }
    }

    // 4. OVERSIZING (ALERT)
    if let Some(risk) = trade.planned_risk {
        if risk > 0.0 && prior_account_planned_risks.len() >= OVERSIZING_MIN_HISTORY {
            let avg_risk: f64 = prior_account_planned_risks.iter().sum::<f64>()
                / prior_account_planned_risks.len() as f64;
            if avg_risk > 0.0 && risk > avg_risk * OVERSIZING_MULTIPLIER {
                flags.push(EvaluatedFlag {
                    code: "OVERSIZING",
                    severity: "ALERT",
                    message: format!(
                        "Planned risk (${:.2}) is {:.1}x above your account average (${:.2}).",
                        risk,
                        risk / avg_risk,
                        avg_risk
                    ),
                });
            }
        }
    }

    // 5. REVENGE_TRADE (ALERT) - opened within 15m after closing a losing trade
    if let Ok(trade_open_dt) = DateTime::parse_from_rfc3339(&trade.opened_at) {
        let trade_open_ms = trade_open_dt.timestamp_millis();
        let mut matched_mins: Option<i64> = None;

        for other in same_day_trades {
            if other.id == trade.id {
                continue;
            }
            let other_net = calculate_net_pnl(other.gross_pnl, other.fees);
            if other_net >= 0.0 {
                continue;
            }
            if let Ok(other_end_dt) = DateTime::parse_from_rfc3339(get_trade_effective_date(other))
            {
                let diff_ms = trade_open_ms - other_end_dt.timestamp_millis();
                if diff_ms >= 0 && diff_ms <= REVENGE_WINDOW_MINUTES * 60_000 {
                    matched_mins = Some(diff_ms / 60_000);
                    break;
                }
            }
        }

        if let Some(mins) = matched_mins {
            flags.push(EvaluatedFlag {
                code: "REVENGE_TRADE",
                severity: "ALERT",
                message: format!(
                    "Opened {}m after closing a losing trade (within {}m cooldown window).",
                    mins, REVENGE_WINDOW_MINUTES
                ),
            });
        }
    }

    // 6. OVERTRADING_DAY (WARN) - 6th or later trade on the same day
    let mut sorted_day: Vec<&Trade> = same_day_trades.iter().collect();
    sorted_day.sort_by(|a, b| a.opened_at.cmp(&b.opened_at));
    if let Some(pos) = sorted_day.iter().position(|t| t.id == trade.id) {
        let day_position = pos + 1;
        if day_position >= OVERTRADING_DAY_THRESHOLD {
            flags.push(EvaluatedFlag {
                code: "OVERTRADING_DAY",
                severity: "WARN",
                message: format!(
                    "Trade #{} of the day (exceeds {}-trade daily soft limit).",
                    day_position,
                    OVERTRADING_DAY_THRESHOLD - 1
                ),
            });
        }
    }

    flags
}

pub fn compute_discipline_pulse(
    trades_with_flags: &[(&Trade, &[DisciplineFlag])],
) -> DisciplinePulseSummary {
    if trades_with_flags.is_empty() {
        return DisciplinePulseSummary {
            total_trades: 0,
            clean_trade_count: 0,
            clean_trade_rate: 100.0,
            alert_count: 0,
            warn_count: 0,
            info_count: 0,
            top_codes: Vec::new(),
        };
    }

    let mut clean_trade_count = 0usize;
    let mut alert_count = 0usize;
    let mut warn_count = 0usize;
    let mut info_count = 0usize;
    let mut code_counts: HashMap<String, DisciplineCodeCount> = HashMap::new();

    for (_, flags) in trades_with_flags {
        if !flags.iter().any(|f| f.severity == "ALERT") {
            clean_trade_count += 1;
        }
        for f in *flags {
            match f.severity.as_str() {
                "ALERT" => alert_count += 1,
                "WARN" => warn_count += 1,
                _ => info_count += 1,
            }
            let entry = code_counts
                .entry(f.code.clone())
                .or_insert_with(|| DisciplineCodeCount {
                    code: f.code.clone(),
                    count: 0,
                    severity: f.severity.clone(),
                });
            entry.count += 1;
        }
    }

    let mut top_codes: Vec<DisciplineCodeCount> = code_counts.into_values().collect();
    top_codes.sort_by(|a, b| b.count.cmp(&a.count));
    top_codes.truncate(4);

    let total = trades_with_flags.len();
    DisciplinePulseSummary {
        total_trades: total,
        clean_trade_count,
        clean_trade_rate: round1((clean_trade_count as f64 / total as f64) * 100.0),
        alert_count,
        warn_count,
        info_count,
        top_codes,
    }
}

/// Recomputes `discipline_flags` transactionally for all trades on `account_id` matching `date_keys`.
pub fn sync_discipline_flags_for_days(
    conn: &mut Connection,
    account_id: &str,
    date_keys: &[String],
) -> Result<(), rusqlite::Error> {
    let unique_dates: HashSet<String> = date_keys
        .iter()
        .filter(|s| !s.trim().is_empty())
        .cloned()
        .collect();
    if unique_dates.is_empty() {
        return Ok(());
    }

    let mut stmt = conn.prepare(
        "SELECT id, account_id, setup_id, symbol, side, contract_type, dte, opened_at, closed_at,
                gross_pnl, fees, entry_price, exit_price, quantity, planned_risk, notes,
                tags, mistakes, self_setup_grade, emotion_tag, import_hash, created_at
         FROM trades
         WHERE account_id = ?1
         ORDER BY opened_at ASC",
    )?;

    let account_trades: Vec<Trade> = stmt
        .query_map(params![account_id], |row| {
            Ok(Trade {
                id: row.get(0)?,
                account_id: row.get(1)?,
                setup_id: row.get(2)?,
                symbol: row.get(3)?,
                side: row.get(4)?,
                contract_type: row.get(5)?,
                dte: row.get(6)?,
                opened_at: row.get(7)?,
                closed_at: row.get(8)?,
                gross_pnl: row.get(9)?,
                fees: row.get(10)?,
                entry_price: row.get(11)?,
                exit_price: row.get(12)?,
                quantity: row.get(13)?,
                planned_risk: row.get(14)?,
                notes: row.get(15)?,
                tags: row.get(16)?,
                mistakes: row.get(17)?,
                self_setup_grade: row.get(18)?,
                emotion_tag: row.get(19)?,
                import_hash: row.get(20)?,
                created_at: row.get(21)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);

    if account_trades.is_empty() {
        return Ok(());
    }

    let mut trades_by_day: HashMap<String, Vec<Trade>> = HashMap::new();
    for t in &account_trades {
        trades_by_day
            .entry(get_trade_date_key(t))
            .or_default()
            .push(t.clone());
    }

    let affected_trades: Vec<&Trade> = account_trades
        .iter()
        .filter(|t| unique_dates.contains(&get_trade_date_key(t)))
        .collect();
    if affected_trades.is_empty() {
        return Ok(());
    }

    let now = Utc::now().to_rfc3339();
    let mut new_flags: Vec<DisciplineFlag> = Vec::new();

    for trade in &affected_trades {
        let day_key = get_trade_date_key(trade);
        let same_day = trades_by_day
            .get(&day_key)
            .map(|v| v.as_slice())
            .unwrap_or(&[]);

        let prior_risks: Vec<f64> = account_trades
            .iter()
            .filter(|other| other.id != trade.id && other.opened_at <= trade.opened_at)
            .filter_map(|other| other.planned_risk.filter(|&r| r > 0.0))
            .collect();

        for flag in evaluate_trade_discipline(trade, same_day, &prior_risks) {
            new_flags.push(DisciplineFlag {
                id: format!("flg_{}", &Uuid::new_v4().to_string()[..12]),
                trade_id: trade.id.clone(),
                code: flag.code.to_string(),
                severity: flag.severity.to_string(),
                message: flag.message,
                created_at: now.clone(),
            });
        }
    }

    let tx = conn.transaction()?;
    for trade in &affected_trades {
        tx.execute(
            "DELETE FROM discipline_flags WHERE trade_id = ?1",
            params![trade.id],
        )?;
    }

    for flag in &new_flags {
        tx.execute(
            "INSERT INTO discipline_flags (id, trade_id, code, severity, message, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                flag.id,
                flag.trade_id,
                flag.code,
                flag.severity,
                flag.message,
                flag.created_at
            ],
        )?;
    }
    tx.commit()?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_trade(
        id: &str,
        opened: &str,
        closed: &str,
        gross: f64,
        fees: f64,
        risk: Option<f64>,
        setup: Option<&str>,
    ) -> Trade {
        Trade {
            id: id.to_string(),
            account_id: "acc_default".to_string(),
            setup_id: setup.map(str::to_string),
            symbol: "SPY 15DEC26 698P".to_string(),
            side: "LONG".to_string(),
            contract_type: Some("PUT".to_string()),
            dte: Some(0),
            opened_at: opened.to_string(),
            closed_at: Some(closed.to_string()),
            gross_pnl: gross,
            fees,
            entry_price: None,
            exit_price: None,
            quantity: Some(1.0),
            planned_risk: risk,
            notes: None,
            tags: None,
            mistakes: None,
            self_setup_grade: None,
            emotion_tag: None,
            import_hash: None,
            created_at: opened.to_string(),
        }
    }

    #[test]
    fn detects_risk_breach_revenge_oversizing_and_missing_setup() {
        let loss = mk_trade(
            "t1",
            "2026-12-15T14:30:00Z",
            "2026-12-15T14:40:00Z",
            -150.0,
            2.0,
            Some(100.0),
            Some("s1"),
        );
        let revenge = mk_trade(
            "t2",
            "2026-12-15T14:45:00Z",
            "2026-12-15T14:55:00Z",
            50.0,
            2.0,
            Some(200.0),
            None,
        );

        let f1 = evaluate_trade_discipline(&loss, &[loss.clone(), revenge.clone()], &[]);
        assert!(f1.iter().any(|f| f.code == "RISK_BREACH" && f.severity == "ALERT"));

        let f2 = evaluate_trade_discipline(
            &revenge,
            &[loss, revenge.clone()],
            &[100.0, 100.0, 100.0],
        );
        assert!(f2.iter().any(|f| f.code == "REVENGE_TRADE" && f.severity == "ALERT"));
        assert!(f2.iter().any(|f| f.code == "OVERSIZING" && f.severity == "ALERT"));
        assert!(f2.iter().any(|f| f.code == "MISSING_SETUP" && f.severity == "INFO"));
    }
}
