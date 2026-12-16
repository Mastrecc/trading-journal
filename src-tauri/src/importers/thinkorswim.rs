use std::collections::{BTreeSet, HashMap};
use chrono::{DateTime, NaiveDate, NaiveDateTime, Utc};
use serde::Serialize;

use crate::importers::{parse_csv_rows, sha256_hex, AssetType};
use crate::metrics::{calculate_net_pnl, infer_dte_from_symbol, round2};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupedTradeFill {
    pub executed_at: String,
    pub side: String,
    pub quantity: f64,
    pub price: f64,
    pub commission: f64,
    pub fill_hash: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedGroupedTrade {
    pub import_hash: String,
    pub instrument_key: String,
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
    pub status: String, // "CLOSED" | "OPEN_INCOMPLETE"
    pub warnings: Vec<String>,
    pub fills: Vec<GroupedTradeFill>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThinkorswimParseResult {
    pub section_found: String,
    pub total_fills: usize,
    pub closed_trades: Vec<ParsedGroupedTrade>,
    pub incomplete_positions: Vec<ParsedGroupedTrade>,
}

#[derive(Debug, Clone)]
struct NormalizedFill {
    executed_at: String,
    side: String,
    quantity: f64,
    price: f64,
    commission: f64,
    pos_effect: String,
    asset_type: AssetType,
    contract_type: String,
    multiplier: f64,
    instrument_key: String,
    display_symbol: String,
    spread: String,
    fill_hash: String,
    source_order: usize,
}

struct CashCommissionEntry {
    executed_ms: i64,
    description: String,
    fee: f64,
    used: bool,
}

fn is_row_blank(row: &[String]) -> bool {
    row.iter().all(|c| c.is_empty())
}

fn parse_numeric(val: Option<&str>) -> f64 {
    let Some(raw) = val else { return 0.0 };
    let cleaned: String = raw
        .chars()
        .filter(|c| !matches!(c, '$' | ',' | ' '))
        .collect();
    if cleaned.is_empty() || cleaned == "--" {
        return 0.0;
    }
    cleaned.parse::<f64>().unwrap_or(0.0)
}

fn parse_tos_datetime(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    for fmt in [
        "%m/%d/%y %H:%M:%S",
        "%m/%d/%Y %H:%M:%S",
        "%m/%d/%y %H:%M",
        "%m/%d/%Y %H:%M",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
    ] {
        if let Ok(ndt) = NaiveDateTime::parse_from_str(trimmed, fmt) {
            return Some(DateTime::<Utc>::from_naive_utc_and_offset(ndt, Utc).to_rfc3339());
        }
    }

    DateTime::parse_from_rfc3339(trimmed)
        .ok()
        .map(|dt| dt.with_timezone(&Utc).to_rfc3339())
}

fn month_code(mon: &str) -> Option<(u32, &'static str)> {
    match mon {
        "JAN" => Some((1, "JAN")),
        "FEB" => Some((2, "FEB")),
        "MAR" => Some((3, "MAR")),
        "APR" => Some((4, "APR")),
        "MAY" => Some((5, "MAY")),
        "JUN" => Some((6, "JUN")),
        "JUL" => Some((7, "JUL")),
        "AUG" => Some((8, "AUG")),
        "SEP" => Some((9, "SEP")),
        "OCT" => Some((10, "OCT")),
        "NOV" => Some((11, "NOV")),
        "DEC" => Some((12, "DEC")),
        _ => None,
    }
}

fn parse_option_expiration(raw: &str) -> Option<(String, String)> {
    // Strip optional suffix like "(Weeklys)"
    let base = raw.split('(').next().unwrap_or("").trim().to_ascii_uppercase();
    if base.is_empty() {
        return None;
    }

    let parts: Vec<&str> = base.split_whitespace().collect();
    if parts.len() == 3 {
        let dd: u32 = parts[0].parse().ok()?;
        let (mm, mon_str) = month_code(parts[1])?;
        let yy_raw: i32 = parts[2].parse().ok()?;
        let year = if yy_raw < 100 { 2000 + yy_raw } else { yy_raw };
        let date = NaiveDate::from_ymd_opt(year, mm, dd)?;
        return Some((
            date.format("%Y-%m-%d").to_string(),
            format!("{:02}{}{:02}", dd, mon_str, year % 100),
        ));
    }

    if let Ok(d) = NaiveDate::parse_from_str(&base, "%m/%d/%y") {
        let mon_names = [
            "JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC",
        ];
        let m_idx = d.month0() as usize;
        return Some((
            d.format("%Y-%m-%d").to_string(),
            format!("{:02}{}{:02}", d.day(), mon_names[m_idx], d.year() % 100),
        ));
    }

    None
}

use chrono::Datelike;

fn extract_cash_balance_commissions(rows: &[Vec<String>]) -> Vec<CashCommissionEntry> {
    let mut entries = Vec::new();
    let Some(start_idx) = rows
        .iter()
        .position(|r| r.iter().any(|c| c.eq_ignore_ascii_case("CASH BALANCE")))
    else {
        return entries;
    };

    let mut header_idx = None;
    for (offset, r) in rows.iter().enumerate().skip(start_idx + 1).take(5) {
        let upper: Vec<String> = r.iter().map(|c| c.to_ascii_uppercase()).collect();
        if upper.iter().any(|c| c == "DATE") && upper.iter().any(|c| c == "TYPE") {
            header_idx = Some(offset);
            break;
        }
    }
    let Some(h_idx) = header_idx else {
        return entries;
    };

    let headers: Vec<String> = rows[h_idx].iter().map(|h| h.to_ascii_uppercase()).collect();
    let col = |name: &str| headers.iter().position(|h| h == name);
    let date_col = col("DATE");
    let time_col = col("TIME");
    let type_col = col("TYPE");
    let desc_col = col("DESCRIPTION");
    let misc_col = headers.iter().position(|h| h.contains("MISC"));
    let comm_col = headers.iter().position(|h| h.contains("COMMISSIONS"));

    let (Some(d_col), Some(t_col), Some(ty_col)) = (date_col, time_col, type_col) else {
        return entries;
    };

    for r in rows.iter().skip(h_idx + 1) {
        if is_row_blank(r) {
            break;
        }
        if !r.get(ty_col).map(|s| s.eq_ignore_ascii_case("TRD")).unwrap_or(false) {
            continue;
        }

        let dt_str = format!(
            "{} {}",
            r.get(d_col).map(String::as_str).unwrap_or(""),
            r.get(t_col).map(String::as_str).unwrap_or("")
        );
        let Some(iso) = parse_tos_datetime(&dt_str) else {
            continue;
        };
        let Ok(dt) = DateTime::parse_from_rfc3339(&iso) else {
            continue;
        };

        let misc = misc_col.map(|c| parse_numeric(r.get(c).map(String::as_str)).abs()).unwrap_or(0.0);
        let comm = comm_col.map(|c| parse_numeric(r.get(c).map(String::as_str)).abs()).unwrap_or(0.0);
        let fee = round2(misc + comm);
        if fee <= 0.0 {
            continue;
        }

        entries.push(CashCommissionEntry {
            executed_ms: dt.timestamp_millis(),
            description: desc_col
                .and_then(|c| r.get(c))
                .map(|s| s.to_ascii_uppercase())
                .unwrap_or_default(),
            fee,
            used: false,
        });
    }

    entries
}

fn find_trade_section(rows: &[Vec<String>]) -> Result<(String, usize), String> {
    for candidate in ["Account Trade History", "Filled Orders"] {
        if let Some(label_idx) = rows
            .iter()
            .position(|r| r.iter().any(|c| c.eq_ignore_ascii_case(candidate)))
        {
            for (i, r) in rows.iter().enumerate().skip(label_idx + 1).take(5) {
                let upper: Vec<String> = r.iter().map(|c| c.to_ascii_uppercase()).collect();
                if upper.iter().any(|c| c == "SIDE") && upper.iter().any(|c| c == "SYMBOL") {
                    return Ok((candidate.to_string(), i));
                }
            }
        }
    }

    if let Some(direct_idx) = rows.iter().position(|r| {
        let upper: Vec<String> = r.iter().map(|c| c.to_ascii_uppercase()).collect();
        upper.iter().any(|c| c == "EXEC TIME")
            && upper.iter().any(|c| c == "SIDE")
            && upper.iter().any(|c| c == "SYMBOL")
            && upper.iter().any(|c| c == "PRICE")
    }) {
        return Ok(("Filled Orders".to_string(), direct_idx));
    }

    Err("Could not find 'Account Trade History' or 'Filled Orders' section in CSV.".to_string())
}

pub fn parse_thinkorswim_csv(
    raw_csv: &str,
    account_id: &str,
) -> Result<ThinkorswimParseResult, String> {
    let rows = parse_csv_rows(raw_csv);
    if rows.len() < 2 {
        return Err("CSV file is empty or unreadable.".to_string());
    }

    let (section_found, header_idx) = find_trade_section(&rows)?;
    let headers: Vec<String> = rows[header_idx]
        .iter()
        .map(|h| h.to_ascii_uppercase())
        .collect();
    let col = |name: &str| headers.iter().position(|h| h == name);

    let exec_time_col = col("EXEC TIME").or_else(|| col("TIME PLACED"));
    let spread_col = col("SPREAD");
    let side_col = col("SIDE");
    let qty_col = col("QTY");
    let pos_effect_col = col("POS EFFECT");
    let symbol_col = col("SYMBOL");
    let exp_col = col("EXP");
    let strike_col = col("STRIKE");
    let type_col = col("TYPE");
    let price_col = col("PRICE");

    let (Some(et_c), Some(sd_c), Some(qt_c), Some(sy_c), Some(pr_c)) =
        (exec_time_col, side_col, qty_col, symbol_col, price_col)
    else {
        return Err("Missing required columns (Exec Time, Side, Qty, Symbol, Price) in CSV.".to_string());
    };

    let mut cash_commissions = extract_cash_balance_commissions(&rows);
    let mut fills: Vec<NormalizedFill> = Vec::new();
    let mut seen_fill_keys: HashMap<String, usize> = HashMap::new();

    for (i, r) in rows.iter().enumerate().skip(header_idx + 1) {
        if is_row_blank(r) {
            break;
        }

        let Some(executed_at) = r.get(et_c).and_then(|s| parse_tos_datetime(s)) else {
            continue;
        };
        let raw_side = r.get(sd_c).map(|s| s.to_ascii_uppercase()).unwrap_or_default();
        if raw_side != "BUY" && raw_side != "SELL" {
            continue;
        }

        let quantity = parse_numeric(r.get(qt_c).map(String::as_str)).abs();
        let price = parse_numeric(r.get(pr_c).map(String::as_str)).abs();
        if quantity <= 0.0 {
            continue;
        }

        let underlying = r
            .get(sy_c)
            .map(|s| s.trim().to_ascii_uppercase())
            .unwrap_or_default();
        if underlying.is_empty() {
            continue;
        }

        let raw_type = type_col
            .and_then(|c| r.get(c))
            .map(|s| s.to_ascii_uppercase())
            .unwrap_or_default();
        let raw_exp = exp_col.and_then(|c| r.get(c)).map(String::as_str).unwrap_or("");
        let raw_strike = strike_col
            .and_then(|c| r.get(c))
            .map(String::as_str)
            .unwrap_or("");
        let spread = spread_col
            .and_then(|c| r.get(c))
            .map(|s| s.to_ascii_uppercase())
            .unwrap_or_else(|| "STOCK".to_string());

        let is_option =
            raw_type == "CALL" || raw_type == "PUT" || (!raw_exp.is_empty() && !raw_strike.is_empty());

        let (asset_type, contract_type, multiplier, instrument_key, display_symbol) = if is_option {
            let opt_char = if raw_type == "PUT" { "P" } else { "C" };
            let c_type = if raw_type == "PUT" { "PUT" } else { "CALL" };
            let parsed_exp = parse_option_expiration(raw_exp);
            let strike_num = parse_numeric(Some(raw_strike));
            let strike_str = if (strike_num.fract()).abs() < 1e-6 {
                format!("{}", strike_num as i64)
            } else {
                format!("{}", strike_num)
            };
            let (exp_iso, exp_compact) = parsed_exp.unwrap_or_else(|| {
                let clean = raw_exp.replace(' ', "-");
                (clean.clone(), raw_exp.replace(' ', ""))
            });
            (
                AssetType::Option,
                c_type.to_string(),
                100.0,
                format!("{}_{}_{}{}", underlying, exp_iso, strike_str, opt_char),
                format!("{} {} {}{}", underlying, exp_compact, strike_str, opt_char),
            )
        } else {
            (
                AssetType::Stock,
                "STOCK".to_string(),
                1.0,
                underlying.clone(),
                underlying.clone(),
            )
        };

        let raw_pos = pos_effect_col
            .and_then(|c| r.get(c))
            .map(|s| s.to_ascii_uppercase())
            .unwrap_or_default();
        let pos_effect = match raw_pos.as_str() {
            "TO OPEN" => "TO OPEN",
            "TO CLOSE" => "TO CLOSE",
            _ => "UNKNOWN",
        }
        .to_string();

        // Match commission from Cash Balance within ±2000ms + underlying
        let mut commission = 0.0;
        if let Ok(dt) = DateTime::parse_from_rfc3339(&executed_at) {
            let exec_ms = dt.timestamp_millis();
            if let Some(entry) = cash_commissions.iter_mut().find(|c| {
                !c.used && (c.executed_ms - exec_ms).abs() <= 2000 && c.description.contains(&underlying)
            }) {
                entry.used = true;
                commission = entry.fee;
            }
        }

        let base_key = format!(
            "{}|{}|{}|{}|{}|{}",
            account_id, instrument_key, executed_at, raw_side, quantity, price
        );
        let seq = *seen_fill_keys.get(&base_key).unwrap_or(&0);
        seen_fill_keys.insert(base_key.clone(), seq + 1);

        fills.push(NormalizedFill {
            executed_at,
            side: raw_side,
            quantity,
            price,
            commission,
            pos_effect,
            asset_type,
            contract_type,
            multiplier,
            instrument_key,
            display_symbol,
            spread,
            fill_hash: sha256_hex(&format!("{}|{}", base_key, seq)),
            source_order: i,
        });
    }

    // Deterministic sort: executed_at ASC, TO OPEN before TO CLOSE, then CSV order
    fills.sort_by(|a, b| {
        a.executed_at
            .cmp(&b.executed_at)
            .then_with(|| match (a.pos_effect.as_str(), b.pos_effect.as_str()) {
                ("TO OPEN", "TO CLOSE") => std::cmp::Ordering::Less,
                ("TO CLOSE", "TO OPEN") => std::cmp::Ordering::Greater,
                _ => std::cmp::Ordering::Equal,
            })
            .then_with(|| a.source_order.cmp(&b.source_order))
    });

    struct OpenAccumulator {
        instrument_key: String,
        symbol: String,
        asset_type: AssetType,
        contract_type: String,
        side: String,
        net_qty: f64,
        opened_at: String,
        buy_notional: f64,
        sell_notional: f64,
        total_fees: f64,
        fills: Vec<GroupedTradeFill>,
        warnings: BTreeSet<String>,
    }

    let finalize_trade = |acc: OpenAccumulator, closed_at: Option<String>, status: &str| {
        let gross_pnl = if status == "CLOSED" {
            round2(acc.sell_notional - acc.buy_notional)
        } else {
            0.0
        };
        let fees = round2(acc.total_fees);
        let net_pnl = if status == "CLOSED" {
            calculate_net_pnl(gross_pnl, fees)
        } else {
            -fees
        };
        let fill_hashes: Vec<&str> = acc.fills.iter().map(|f| f.fill_hash.as_str()).collect();
        let import_hash = sha256_hex(&format!(
            "{}|{}|{}|{}|{}",
            account_id,
            acc.instrument_key,
            acc.opened_at,
            closed_at.as_deref().unwrap_or("OPEN"),
            fill_hashes.join(",")
        ));

        let entry_side = if acc.side == "LONG" { "BUY" } else { "SELL" };
        let entry_fills: Vec<&GroupedTradeFill> =
            acc.fills.iter().filter(|f| f.side == entry_side).collect();
        let exit_fills: Vec<&GroupedTradeFill> =
            acc.fills.iter().filter(|f| f.side != entry_side).collect();
        let e_qty: f64 = entry_fills.iter().map(|f| f.quantity).sum();
        let x_qty: f64 = exit_fills.iter().map(|f| f.quantity).sum();

        let entry_price = if e_qty > 0.0 {
            Some(round2(
                entry_fills.iter().map(|f| f.price * f.quantity).sum::<f64>() / e_qty,
            ))
        } else {
            None
        };
        let exit_price = if x_qty > 0.0 {
            Some(round2(
                exit_fills.iter().map(|f| f.price * f.quantity).sum::<f64>() / x_qty,
            ))
        } else {
            None
        };
        let dte = if acc.asset_type == AssetType::Option {
            infer_dte_from_symbol(&acc.symbol, &acc.opened_at)
        } else {
            None
        };

        ParsedGroupedTrade {
            import_hash,
            instrument_key: acc.instrument_key,
            symbol: acc.symbol,
            asset_type: acc.asset_type,
            contract_type: acc.contract_type,
            dte,
            side: acc.side,
            opened_at: acc.opened_at,
            closed_at,
            gross_pnl,
            fees,
            net_pnl,
            entry_price,
            exit_price,
            quantity: if e_qty > 0.0 { Some(e_qty) } else { None },
            status: status.to_string(),
            warnings: acc.warnings.into_iter().collect(),
            fills: acc.fills,
        }
    };

    let mut open_by_instrument: HashMap<String, OpenAccumulator> = HashMap::new();
    let mut closed_trades: Vec<ParsedGroupedTrade> = Vec::new();
    let total_fills = fills.len();

    for fill in fills {
        let mut remaining_qty = fill.quantity;
        let mut remaining_comm = fill.commission;

        while remaining_qty > 1e-9 {
            if !open_by_instrument.contains_key(&fill.instrument_key) {
                let mut warnings = BTreeSet::new();
                if fill.spread != "STOCK" && fill.spread != "SINGLE" {
                    warnings.insert(format!("Multi-leg spread ({}) grouped by leg", fill.spread));
                }
                open_by_instrument.insert(
                    fill.instrument_key.clone(),
                    OpenAccumulator {
                        instrument_key: fill.instrument_key.clone(),
                        symbol: fill.display_symbol.clone(),
                        asset_type: fill.asset_type,
                        contract_type: fill.contract_type.clone(),
                        side: if fill.side == "BUY" {
                            "LONG".to_string()
                        } else {
                            "SHORT".to_string()
                        },
                        net_qty: 0.0,
                        opened_at: fill.executed_at.clone(),
                        buy_notional: 0.0,
                        sell_notional: 0.0,
                        total_fees: 0.0,
                        fills: Vec::new(),
                        warnings,
                    },
                );
            }

            let is_closed = {
                let acc = open_by_instrument.get_mut(&fill.instrument_key).unwrap();
                let signed_delta = if fill.side == "BUY" {
                    remaining_qty
                } else {
                    -remaining_qty
                };
                let prev_net = acc.net_qty;
                let next_net = prev_net + signed_delta;
                let crosses_zero = (prev_net > 0.0 && next_net < 0.0) || (prev_net < 0.0 && next_net > 0.0);

                let slice_qty = if crosses_zero {
                    prev_net.abs()
                } else {
                    remaining_qty
                };
                let slice_comm = if crosses_zero {
                    round2((remaining_comm * slice_qty) / remaining_qty)
                } else {
                    remaining_comm
                };

                let slice_notional = slice_qty * fill.price * fill.multiplier;
                if fill.side == "BUY" {
                    acc.buy_notional += slice_notional;
                    acc.net_qty += slice_qty;
                } else {
                    acc.sell_notional += slice_notional;
                    acc.net_qty -= slice_qty;
                }
                acc.total_fees += slice_comm;

                let fill_hash = if crosses_zero {
                    sha256_hex(&format!("{}|slice|{}", fill.fill_hash, slice_qty))
                } else {
                    fill.fill_hash.clone()
                };

                acc.fills.push(GroupedTradeFill {
                    executed_at: fill.executed_at.clone(),
                    side: fill.side.clone(),
                    quantity: slice_qty,
                    price: fill.price,
                    commission: slice_comm,
                    fill_hash,
                });

                remaining_qty -= slice_qty;
                remaining_comm = round2(remaining_comm - slice_comm);
                acc.net_qty.abs() < 1e-6
            };

            if is_closed {
                let acc = open_by_instrument.remove(&fill.instrument_key).unwrap();
                closed_trades.push(finalize_trade(
                    acc,
                    Some(fill.executed_at.clone()),
                    "CLOSED",
                ));
            }
        }
    }

    let mut incomplete_positions = Vec::new();
    for (_, mut acc) in open_by_instrument {
        acc.warnings.insert(format!(
            "Open or partial position (net qty {}{})",
            if acc.net_qty > 0.0 { "+" } else { "" },
            acc.net_qty
        ));
        incomplete_positions.push(finalize_trade(acc, None, "OPEN_INCOMPLETE"));
    }

    Ok(ThinkorswimParseResult {
        section_found,
        total_fills,
        closed_trades,
        incomplete_positions,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_TOS_CSV: &str = "\
Account Statement for 123456789

Cash Balance
DATE,TIME,TYPE,REF #,DESCRIPTION,Misc Fees,Commissions & Fees,AMOUNT,BALANCE
12/15/26,09:35:10,TRD,1001,BOT +2 SPY 100 18 DEC 26 590 CALL @1.85,-0.02,-1.30,-371.32,24628.68
12/15/26,10:02:44,TRD,1002,SOLD -2 SPY 100 18 DEC 26 590 CALL @3.45,-0.04,-1.30,688.66,25317.34

Account Trade History
,Exec Time,Spread,Side,Qty,Pos Effect,Symbol,Exp,Strike,Type,Price,Net Price,Order Type
,12/15/26 09:35:10,SINGLE,BUY,+2,TO OPEN,SPY,18 DEC 26,590,CALL,1.85,1.85,LMT
,12/15/26 10:02:44,SINGLE,SELL,-2,TO CLOSE,SPY,18 DEC 26,590,CALL,3.45,3.45,LMT
,12/15/26 09:40:00,STOCK,BUY,+50,TO OPEN,NVDA,,,STOCK,130.00,130.00,LMT
,12/15/26 09:45:00,STOCK,BUY,+50,TO OPEN,NVDA,,,STOCK,132.00,132.00,LMT
,12/15/26 10:15:00,STOCK,SELL,-100,TO CLOSE,NVDA,,,STOCK,135.00,135.00,MKT
,12/15/26 11:00:00,STOCK,BUY,+10,TO OPEN,AAPL,,,STOCK,200.00,200.00,MKT
,12/15/26 11:10:00,STOCK,SELL,-15,TO CLOSE,AAPL,,,STOCK,205.00,205.00,MKT
";

    #[test]
    fn parses_options_stocks_commissions_and_zero_flip() {
        let res = parse_thinkorswim_csv(SAMPLE_TOS_CSV, "acc_default").unwrap();
        assert_eq!(res.section_found, "Account Trade History");
        assert_eq!(res.total_fills, 7);
        assert_eq!(res.closed_trades.len(), 3);
        assert_eq!(res.incomplete_positions.len(), 1);

        let spy = res
            .closed_trades
            .iter()
            .find(|t| t.symbol == "SPY 18DEC26 590C")
            .unwrap();
        assert_eq!(spy.asset_type, AssetType::Option);
        assert_eq!(spy.contract_type, "CALL");
        assert_eq!(spy.dte, Some(3));
        assert_eq!(spy.gross_pnl, 320.0);
        assert_eq!(spy.fees, 2.66);
        assert_eq!(spy.net_pnl, 317.34);
        assert_eq!(spy.entry_price, Some(1.85));
        assert_eq!(spy.exit_price, Some(3.45));
        assert_eq!(spy.quantity, Some(2.0));

        let nvda = res
            .closed_trades
            .iter()
            .find(|t| t.symbol == "NVDA")
            .unwrap();
        assert_eq!(nvda.gross_pnl, 400.0);
        assert_eq!(nvda.entry_price, Some(131.0));
        assert_eq!(nvda.exit_price, Some(135.0));

        let aapl = res
            .closed_trades
            .iter()
            .find(|t| t.symbol == "AAPL")
            .unwrap();
        assert_eq!(aapl.gross_pnl, 50.0);
        assert_eq!(res.incomplete_positions[0].symbol, "AAPL");
        assert_eq!(res.incomplete_positions[0].side, "SHORT");
    }
}
