use std::collections::HashMap;
use crate::importers::thinkorswim::{GroupedTradeFill, ParsedGroupedTrade, ThinkorswimParseResult};
use crate::importers::{sha256_hex, AssetType};
use crate::metrics::{calculate_net_pnl, infer_dte_from_symbol, round2};

#[derive(Debug, Clone)]
pub struct GenericBrokerFill {
    pub executed_at: String,
    pub side: String, // "BUY" | "SELL"
    pub quantity: f64,
    pub price: f64,
    pub commission: f64,
    pub asset_type: AssetType,
    pub contract_type: String, // "CALL" | "PUT" | "STOCK"
    pub multiplier: f64,
    pub instrument_key: String,
    pub display_symbol: String,
    pub fill_hash: String,
    pub source_order: usize,
}

/// Groups normalized broker fills flat-to-flat per instrument, splitting on zero-crossing flips.
pub fn group_fills_flat_to_flat(
    mut fills: Vec<GenericBrokerFill>,
    account_id: &str,
    broker_tag: &str,
    section_found: String,
) -> ThinkorswimParseResult {
    let total_fills = fills.len();
    fills.sort_by(|a, b| {
        a.executed_at
            .cmp(&b.executed_at)
            .then_with(|| a.source_order.cmp(&b.source_order))
    });

    struct OpenState {
        net_qty: f64,
        side: String,
        symbol: String,
        asset_type: AssetType,
        contract_type: String,
        fills: Vec<GroupedTradeFill>,
        gross_pnl: f64,
        fees: f64,
        open_qty: f64,
        open_notional: f64,
        close_qty: f64,
        close_notional: f64,
    }

    let mut open_map: HashMap<String, OpenState> = HashMap::new();
    let mut closed_trades: Vec<ParsedGroupedTrade> = Vec::new();

    for f in fills {
        let signed = if f.side == "BUY" { f.quantity } else { -f.quantity };
        let key = f.instrument_key.clone();

        let state = open_map.entry(key.clone()).or_insert_with(|| OpenState {
            net_qty: 0.0,
            side: if signed > 0.0 {
                "LONG".to_string()
            } else {
                "SHORT".to_string()
            },
            symbol: f.display_symbol.clone(),
            asset_type: f.asset_type,
            contract_type: f.contract_type.clone(),
            fills: Vec::new(),
            gross_pnl: 0.0,
            fees: 0.0,
            open_qty: 0.0,
            open_notional: 0.0,
            close_qty: 0.0,
            close_notional: 0.0,
        });

        let prev_net = state.net_qty;
        let next_net = prev_net + signed;

        // Check zero-crossing flip (e.g., +2 -> -1)
        let is_flip = prev_net.abs() > 1e-9
            && next_net.abs() > 1e-9
            && prev_net.signum() != next_net.signum();

        if is_flip {
            let close_part = prev_net.abs();
            let remain_part = f.quantity - close_part;
            let close_comm = round2(f.commission * (close_part / f.quantity));
            let remain_comm = round2((f.commission - close_comm).max(0.0));

            let cash_flow = if f.side == "BUY" {
                -close_part * f.price * f.multiplier
            } else {
                close_part * f.price * f.multiplier
            };
            state.gross_pnl += cash_flow;
            state.fees += close_comm;
            state.close_qty += close_part;
            state.close_notional += close_part * f.price;
            state.fills.push(GroupedTradeFill {
                executed_at: f.executed_at.clone(),
                side: f.side.clone(),
                quantity: close_part,
                price: f.price,
                commission: close_comm,
                fill_hash: format!("{}:close", f.fill_hash),
            });

            if let Some(finished) = open_map.remove(&key) {
                closed_trades.push(finalize_group(
                    account_id,
                    broker_tag,
                    &key,
                    finished.symbol,
                    finished.asset_type,
                    finished.contract_type,
                    finished.side,
                    finished.fills,
                    finished.gross_pnl,
                    finished.fees,
                    finished.open_qty,
                    finished.open_notional,
                    finished.close_qty,
                    finished.close_notional,
                    true,
                ));
            }

            let new_signed = if f.side == "BUY" {
                remain_part
            } else {
                -remain_part
            };
            let new_cash_flow = if f.side == "BUY" {
                -remain_part * f.price * f.multiplier
            } else {
                remain_part * f.price * f.multiplier
            };
            open_map.insert(
                key,
                OpenState {
                    net_qty: new_signed,
                    side: if new_signed > 0.0 {
                        "LONG".to_string()
                    } else {
                        "SHORT".to_string()
                    },
                    symbol: f.display_symbol,
                    asset_type: f.asset_type,
                    contract_type: f.contract_type,
                    fills: vec![GroupedTradeFill {
                        executed_at: f.executed_at,
                        side: f.side,
                        quantity: remain_part,
                        price: f.price,
                        commission: remain_comm,
                        fill_hash: format!("{}:flip", f.fill_hash),
                    }],
                    gross_pnl: new_cash_flow,
                    fees: remain_comm,
                    open_qty: remain_part,
                    open_notional: remain_part * f.price,
                    close_qty: 0.0,
                    close_notional: 0.0,
                },
            );
            continue;
        }

        let is_opening = prev_net.abs() < 1e-9 || prev_net.signum() == signed.signum();
        let cash_flow = if f.side == "BUY" {
            -f.quantity * f.price * f.multiplier
        } else {
            f.quantity * f.price * f.multiplier
        };

        state.net_qty = next_net;
        state.gross_pnl += cash_flow;
        state.fees += f.commission;
        if is_opening {
            state.open_qty += f.quantity;
            state.open_notional += f.quantity * f.price;
        } else {
            state.close_qty += f.quantity;
            state.close_notional += f.quantity * f.price;
        }
        state.fills.push(GroupedTradeFill {
            executed_at: f.executed_at,
            side: f.side,
            quantity: f.quantity,
            price: f.price,
            commission: f.commission,
            fill_hash: f.fill_hash,
        });

        if state.net_qty.abs() < 1e-9 {
            if let Some(finished) = open_map.remove(&key) {
                closed_trades.push(finalize_group(
                    account_id,
                    broker_tag,
                    &key,
                    finished.symbol,
                    finished.asset_type,
                    finished.contract_type,
                    finished.side,
                    finished.fills,
                    finished.gross_pnl,
                    finished.fees,
                    finished.open_qty,
                    finished.open_notional,
                    finished.close_qty,
                    finished.close_notional,
                    true,
                ));
            }
        }
    }

    let mut incomplete_positions: Vec<ParsedGroupedTrade> = open_map
        .into_iter()
        .map(|(key, st)| {
            finalize_group(
                account_id,
                broker_tag,
                &key,
                st.symbol,
                st.asset_type,
                st.contract_type,
                st.side,
                st.fills,
                st.gross_pnl,
                st.fees,
                st.open_qty,
                st.open_notional,
                st.close_qty,
                st.close_notional,
                false,
            )
        })
        .collect();

    closed_trades.sort_by(|a, b| b.opened_at.cmp(&a.opened_at));
    incomplete_positions.sort_by(|a, b| b.opened_at.cmp(&a.opened_at));

    ThinkorswimParseResult {
        section_found,
        total_fills,
        closed_trades,
        incomplete_positions,
    }
}

#[allow(clippy::too_many_arguments)]
fn finalize_group(
    account_id: &str,
    broker_tag: &str,
    instrument_key: &str,
    symbol: String,
    asset_type: AssetType,
    contract_type: String,
    side: String,
    fills: Vec<GroupedTradeFill>,
    gross_pnl_raw: f64,
    fees_raw: f64,
    open_qty: f64,
    open_notional: f64,
    close_qty: f64,
    close_notional: f64,
    closed: bool,
) -> ParsedGroupedTrade {
    let opened_at = fills
        .first()
        .map(|f| f.executed_at.clone())
        .unwrap_or_default();
    let closed_at = if closed {
        fills.last().map(|f| f.executed_at.clone())
    } else {
        None
    };

    let gross_pnl = if closed { round2(gross_pnl_raw) } else { 0.0 };
    let fees = round2(fees_raw);
    let net_pnl = if closed {
        calculate_net_pnl(gross_pnl, fees)
    } else {
        round2(-fees)
    };

    let entry_price = if open_qty > 1e-9 {
        Some((open_notional / open_qty * 10000.0).round() / 10000.0)
    } else {
        None
    };
    let exit_price = if close_qty > 1e-9 {
        Some((close_notional / close_qty * 10000.0).round() / 10000.0)
    } else {
        None
    };
    let quantity = if open_qty > 1e-9 {
        Some(open_qty)
    } else {
        None
    };

    let dte = infer_dte_from_symbol(&symbol, &opened_at);
    let fill_sig = fills
        .iter()
        .map(|f| f.fill_hash.as_str())
        .collect::<Vec<_>>()
        .join(",");
    let import_hash = sha256_hex(&format!(
        "{}|{}|{}|{}|{}|{}",
        account_id,
        broker_tag,
        instrument_key,
        side,
        opened_at,
        fill_sig
    ));

    let warnings = if closed {
        Vec::new()
    } else {
        vec!["Position did not return to flat (0) within this CSV export.".to_string()]
    };

    ParsedGroupedTrade {
        import_hash,
        instrument_key: instrument_key.to_string(),
        symbol,
        asset_type,
        contract_type,
        dte,
        side,
        opened_at,
        closed_at,
        gross_pnl,
        fees,
        net_pnl,
        entry_price,
        exit_price,
        quantity,
        status: if closed {
            "CLOSED".to_string()
        } else {
            "OPEN_INCOMPLETE".to_string()
        },
        warnings,
        fills,
    }
}

/// Parses OCC option symbol (e.g. `SPY   261215P00698000` -> `("SPY 15DEC26 698 PUT", "PUT")`).
pub fn parse_occ_option_symbol(raw: &str) -> Option<(String, String, String)> {
    let compact = raw.trim().replace(' ', "");
    if compact.len() < 16 {
        return None;
    }
    let tail_start = compact.len().checked_sub(15)?;
    let underlying = compact[..tail_start].to_ascii_uppercase();
    let tail = &compact[tail_start..];
    if underlying.is_empty() || !underlying.chars().all(|c| c.is_ascii_alphanumeric() || c == '.') {
        return None;
    }
    let yy = &tail[0..2];
    let mm: u32 = tail[2..4].parse().ok()?;
    let dd: u32 = tail[4..6].parse().ok()?;
    let cp = tail.chars().nth(6)?.to_ascii_uppercase();
    if cp != 'C' && cp != 'P' {
        return None;
    }
    let strike_milli: u64 = tail[7..15].parse().ok()?;
    let strike = strike_milli as f64 / 1000.0;
    let month_abbr = match mm {
        1 => "JAN",
        2 => "FEB",
        3 => "MAR",
        4 => "APR",
        5 => "MAY",
        6 => "JUN",
        7 => "JUL",
        8 => "AUG",
        9 => "SEP",
        10 => "OCT",
        11 => "NOV",
        12 => "DEC",
        _ => return None,
    };
    let contract_type = if cp == 'C' { "CALL" } else { "PUT" }.to_string();
    let strike_str = if (strike - strike.round()).abs() < 1e-6 {
        format!("{}", strike.round() as i64)
    } else {
        format!("{:.2}", strike)
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_string()
    };
    let display = format!("{} {}{}{} {} {}", underlying, dd, month_abbr, yy, strike_str, contract_type);
    let key = format!("OPT:{}:{}{}{}:{}:{}", underlying, dd, month_abbr, yy, strike_str, contract_type);
    Some((display, key, contract_type))
}
