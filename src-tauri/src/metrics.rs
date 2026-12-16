use std::collections::BTreeMap;
use chrono::{Datelike, Duration, NaiveDate};
use crate::models::{
    DailyPnlSummary, DashboardMetrics, EquityCurvePoint, PlaybookSetup, SetupPerformanceRow,
    Trade, WeeklyPnlSummary,
};

pub fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

pub fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

/// Single source of truth for Net P&L: gross_pnl - fees.
pub fn calculate_net_pnl(gross_pnl: f64, fees: f64) -> f64 {
    round2(gross_pnl - fees)
}

/// Single source of truth for R-Multiple. Returns None if planned_risk is missing or <= 0.
pub fn calculate_r_multiple(net_pnl: f64, planned_risk: Option<f64>) -> Option<f64> {
    let risk = planned_risk?;
    if risk <= 0.0 {
        return None;
    }
    Some(round2(net_pnl / risk))
}

pub fn get_trade_effective_date(trade: &Trade) -> &str {
    trade.closed_at.as_deref().unwrap_or(&trade.opened_at)
}

pub fn get_trade_date_key(trade: &Trade) -> String {
    get_trade_effective_date(trade)
        .chars()
        .take(10)
        .collect()
}

fn month_number(mon: &str) -> Option<u32> {
    match mon {
        "JAN" => Some(1),
        "FEB" => Some(2),
        "MAR" => Some(3),
        "APR" => Some(4),
        "MAY" => Some(5),
        "JUN" => Some(6),
        "JUL" => Some(7),
        "AUG" => Some(8),
        "SEP" => Some(9),
        "OCT" => Some(10),
        "NOV" => Some(11),
        "DEC" => Some(12),
        _ => None,
    }
}

/// Infers Days To Expiration (DTE) from an option symbol (e.g. "SPY 15DEC26 698P")
/// and the trade's opened_at ISO timestamp.
pub fn infer_dte_from_symbol(symbol: &str, opened_at: &str) -> Option<i64> {
    let upper = symbol.to_ascii_uppercase();
    let exp_date = upper.split_whitespace().find_map(|tok| {
        if tok.len() == 7 {
            let dd: u32 = tok[0..2].parse().ok()?;
            let mm: u32 = month_number(&tok[2..5])?;
            let yy: i32 = tok[5..7].parse().ok()?;
            NaiveDate::from_ymd_opt(2000 + yy, mm, dd)
        } else {
            None
        }
    })?;

    let open_str: String = opened_at.chars().take(10).collect();
    let open_date = NaiveDate::parse_from_str(&open_str, "%Y-%m-%d").ok()?;
    let diff = (exp_date - open_date).num_days();
    Some(diff.max(0))
}

pub fn compute_dashboard_metrics(trades: &[Trade], initial_balance: f64) -> DashboardMetrics {
    if trades.is_empty() {
        return DashboardMetrics {
            trade_count: 0,
            win_count: 0,
            loss_count: 0,
            breakeven_count: 0,
            net_pnl: 0.0,
            gross_pnl: 0.0,
            total_fees: 0.0,
            win_rate: 0.0,
            profit_factor: None,
            expectancy: 0.0,
            avg_win: 0.0,
            avg_loss: 0.0,
            avg_r: None,
            max_drawdown: 0.0,
            current_balance: initial_balance,
        };
    }

    let mut sorted: Vec<&Trade> = trades.iter().collect();
    sorted.sort_by(|a, b| get_trade_effective_date(a).cmp(get_trade_effective_date(b)));

    let mut total_gross = 0.0;
    let mut total_fees = 0.0;
    let mut total_net = 0.0;
    let mut win_count = 0usize;
    let mut loss_count = 0usize;
    let mut breakeven_count = 0usize;
    let mut total_win_net = 0.0;
    let mut total_loss_abs = 0.0;
    let mut r_sum = 0.0;
    let mut r_count = 0usize;

    let mut equity = initial_balance;
    let mut peak_equity = initial_balance;
    let mut max_drawdown = 0.0;

    for t in &sorted {
        let net = calculate_net_pnl(t.gross_pnl, t.fees);
        total_gross += t.gross_pnl;
        total_fees += t.fees;
        total_net += net;

        if net > 0.0 {
            win_count += 1;
            total_win_net += net;
        } else if net < 0.0 {
            loss_count += 1;
            total_loss_abs += net.abs();
        } else {
            breakeven_count += 1;
        }

        if let Some(r) = calculate_r_multiple(net, t.planned_risk) {
            r_sum += r;
            r_count += 1;
        }

        equity += net;
        if equity > peak_equity {
            peak_equity = equity;
        }
        let dd = peak_equity - equity;
        if dd > max_drawdown {
            max_drawdown = dd;
        }
    }

    let trade_count = trades.len();
    let decided = win_count + loss_count;
    let win_rate = if decided > 0 {
        round1((win_count as f64 / decided as f64) * 100.0)
    } else {
        0.0
    };

    let profit_factor = if total_loss_abs > 0.0 {
        Some(round2(total_win_net / total_loss_abs))
    } else {
        None
    };

    let avg_win = if win_count > 0 {
        round2(total_win_net / win_count as f64)
    } else {
        0.0
    };
    let avg_loss = if loss_count > 0 {
        round2(-(total_loss_abs / loss_count as f64))
    } else {
        0.0
    };
    let expectancy = round2(total_net / trade_count as f64);
    let avg_r = if r_count > 0 {
        Some(round2(r_sum / r_count as f64))
    } else {
        None
    };

    DashboardMetrics {
        trade_count,
        win_count,
        loss_count,
        breakeven_count,
        net_pnl: round2(total_net),
        gross_pnl: round2(total_gross),
        total_fees: round2(total_fees),
        win_rate,
        profit_factor,
        expectancy,
        avg_win,
        avg_loss,
        avg_r,
        max_drawdown: round2(max_drawdown),
        current_balance: round2(initial_balance + total_net),
    }
}

pub fn build_equity_curve(trades: &[Trade], initial_balance: f64) -> Vec<EquityCurvePoint> {
    let mut sorted: Vec<&Trade> = trades.iter().collect();
    sorted.sort_by(|a, b| get_trade_effective_date(a).cmp(get_trade_effective_date(b)));

    let mut cumulative_pnl = 0.0;
    let mut peak_equity = initial_balance;

    sorted
        .into_iter()
        .enumerate()
        .map(|(idx, t)| {
            let net_pnl = calculate_net_pnl(t.gross_pnl, t.fees);
            cumulative_pnl = round2(cumulative_pnl + net_pnl);
            let equity = round2(initial_balance + cumulative_pnl);
            if equity > peak_equity {
                peak_equity = equity;
            }
            let drawdown = round2(peak_equity - equity);
            let date = get_trade_effective_date(t).to_string();
            let label = if date.len() >= 10 {
                date[5..10].to_string()
            } else {
                date.clone()
            };

            EquityCurvePoint {
                index: idx + 1,
                date,
                label,
                trade_id: t.id.clone(),
                symbol: t.symbol.clone(),
                net_pnl,
                cumulative_pnl,
                equity,
                drawdown,
            }
        })
        .collect()
}

pub fn build_daily_pnl_map(trades: &[Trade]) -> BTreeMap<String, DailyPnlSummary> {
    let mut map: BTreeMap<String, DailyPnlSummary> = BTreeMap::new();

    for t in trades {
        let date = get_trade_date_key(t);
        let net_pnl = calculate_net_pnl(t.gross_pnl, t.fees);
        let entry = map.entry(date.clone()).or_insert_with(|| DailyPnlSummary {
            date,
            net_pnl: 0.0,
            trade_count: 0,
            wins: 0,
            losses: 0,
        });
        entry.net_pnl = round2(entry.net_pnl + net_pnl);
        entry.trade_count += 1;
        if net_pnl > 0.0 {
            entry.wins += 1;
        } else if net_pnl < 0.0 {
            entry.losses += 1;
        }
    }

    map
}

pub fn build_weekly_pnl_summaries(trades: &[Trade]) -> Vec<WeeklyPnlSummary> {
    let mut by_week: BTreeMap<String, WeeklyPnlSummary> = BTreeMap::new();

    for t in trades {
        let date_key = get_trade_date_key(t);
        let Ok(d) = NaiveDate::parse_from_str(&date_key, "%Y-%m-%d") else {
            continue;
        };
        let days_from_sun = d.weekday().num_days_from_sunday() as i64;
        let week_start = d - Duration::days(days_from_sun);
        let week_end = week_start + Duration::days(6);
        let start_key = week_start.format("%Y-%m-%d").to_string();
        let end_key = week_end.format("%Y-%m-%d").to_string();

        let net_pnl = calculate_net_pnl(t.gross_pnl, t.fees);
        let entry = by_week
            .entry(start_key.clone())
            .or_insert_with(|| WeeklyPnlSummary {
                week_start: start_key,
                week_end: end_key,
                net_pnl: 0.0,
                trade_count: 0,
            });
        entry.net_pnl = round2(entry.net_pnl + net_pnl);
        entry.trade_count += 1;
    }

    by_week.into_values().collect()
}

pub fn parse_json_string_array(raw: Option<&str>) -> Vec<String> {
    let Some(s) = raw else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<String>>(s).unwrap_or_default()
}

pub fn compute_setup_breakdown(
    setups: &[PlaybookSetup],
    trades: &[Trade],
) -> Vec<SetupPerformanceRow> {
    let mut rows: Vec<SetupPerformanceRow> = setups
        .iter()
        .map(|setup| {
            let group: Vec<Trade> = trades
                .iter()
                .filter(|t| t.setup_id.as_deref() == Some(&setup.id))
                .cloned()
                .collect();
            SetupPerformanceRow {
                setup_id: Some(setup.id.clone()),
                name: setup.name.clone(),
                description: setup.description.clone(),
                color: setup.color.clone(),
                target_r: setup.target_r,
                session_window: setup.session_window.clone(),
                rules: parse_json_string_array(setup.rules.as_deref()),
                metrics: compute_dashboard_metrics(&group, 0.0),
            }
        })
        .collect();

    let unassigned: Vec<Trade> = trades
        .iter()
        .filter(|t| t.setup_id.is_none())
        .cloned()
        .collect();
    if !unassigned.is_empty() {
        rows.push(SetupPerformanceRow {
            setup_id: None,
            name: "Unassigned (No Playbook)".to_string(),
            description: Some("Trades executed without a linked playbook setup".to_string()),
            color: "#64748b".to_string(),
            target_r: None,
            session_window: None,
            rules: Vec::new(),
            metrics: compute_dashboard_metrics(&unassigned, 0.0),
        });
    }

    rows
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_trade(id: &str, gross: f64, fees: f64, risk: Option<f64>, opened: &str) -> Trade {
        Trade {
            id: id.to_string(),
            account_id: "acc_default".to_string(),
            setup_id: None,
            symbol: "SPY 15DEC26 698P".to_string(),
            side: "LONG".to_string(),
            contract_type: Some("PUT".to_string()),
            dte: Some(0),
            opened_at: opened.to_string(),
            closed_at: Some(opened.to_string()),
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
    fn net_pnl_and_r_multiple_handle_zero_risk() {
        assert_eq!(calculate_net_pnl(320.0, 2.6), 317.4);
        assert_eq!(calculate_r_multiple(317.4, Some(100.0)), Some(3.17));
        assert_eq!(calculate_r_multiple(317.4, Some(0.0)), None);
        assert_eq!(calculate_r_multiple(317.4, None), None);
    }

    #[test]
    fn infers_dte_from_option_symbol() {
        assert_eq!(
            infer_dte_from_symbol("SPY 15DEC26 698P", "2026-12-15T10:00:00Z"),
            Some(0)
        );
        assert_eq!(
            infer_dte_from_symbol("SPY 16DEC26 700C", "2026-12-15T10:00:00Z"),
            Some(1)
        );
        assert_eq!(infer_dte_from_symbol("NVDA", "2026-12-15T10:00:00Z"), None);
    }

    #[test]
    fn computes_dashboard_metrics_and_weekly_totals() {
        let trades = vec![
            sample_trade("t1", 200.0, 2.0, Some(100.0), "2026-12-14T10:00:00Z"),
            sample_trade("t2", -100.0, 2.0, Some(100.0), "2026-12-15T10:00:00Z"),
        ];
        let m = compute_dashboard_metrics(&trades, 25000.0);
        assert_eq!(m.trade_count, 2);
        assert_eq!(m.win_count, 1);
        assert_eq!(m.loss_count, 1);
        assert_eq!(m.net_pnl, 96.0);
        assert_eq!(m.win_rate, 50.0);
        assert_eq!(m.profit_factor, Some(1.94));
        assert_eq!(m.current_balance, 25096.0);

        let weekly = build_weekly_pnl_summaries(&trades);
        assert_eq!(weekly.len(), 1);
        assert_eq!(weekly[0].net_pnl, 96.0);
        assert_eq!(weekly[0].trade_count, 2);
    }
}
