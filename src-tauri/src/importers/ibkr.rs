use chrono::{DateTime, NaiveDate, NaiveDateTime, Utc};
use crate::importers::flat_to_flat::{
    group_fills_flat_to_flat, parse_occ_option_symbol, GenericBrokerFill,
};
use crate::importers::thinkorswim::ThinkorswimParseResult;
use crate::importers::{parse_csv_rows, sha256_hex, AssetType};

fn parse_num(raw: Option<&str>) -> f64 {
    let Some(s) = raw else { return 0.0 };
    let cleaned: String = s
        .chars()
        .filter(|c| !matches!(c, '$' | ',' | ' ' | '+'))
        .collect();
    cleaned.parse::<f64>().unwrap_or(0.0)
}

fn parse_ibkr_datetime(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        return Some(dt.with_timezone(&Utc).to_rfc3339());
    }
    let normalized = s.replace(", ", " ").replace(';', " ");
    let formats = [
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%Y%m%d %H:%M:%S",
        "%Y%m%d %H%M%S",
        "%m/%d/%Y %H:%M:%S",
        "%m/%d/%Y %H:%M",
        "%m/%d/%y %H:%M:%S",
    ];
    for fmt in formats {
        if let Ok(ndt) = NaiveDateTime::parse_from_str(&normalized, fmt) {
            return Some(DateTime::<Utc>::from_naive_utc_and_offset(ndt, Utc).to_rfc3339());
        }
    }
    for fmt in ["%Y-%m-%d", "%Y%m%d", "%m/%d/%Y"] {
        if let Ok(nd) = NaiveDate::parse_from_str(&normalized, fmt) {
            if let Some(ndt) = nd.and_hms_opt(14, 30, 0) {
                return Some(DateTime::<Utc>::from_naive_utc_and_offset(ndt, Utc).to_rfc3339());
            }
        }
    }
    None
}

/// Parses IBKR option symbols like `SPY 15DEC26 698 P`, `SPY 15DEC26 698.0 PUT`, or OCC format.
fn normalize_ibkr_instrument(
    raw_symbol: &str,
    asset_cat: &str,
) -> (AssetType, String, f64, String, String) {
    let sym = raw_symbol.trim();
    let cat_upper = asset_cat.trim().to_ascii_uppercase();

    if let Some((display, key, cp)) = parse_occ_option_symbol(sym) {
        return (AssetType::Option, cp, 100.0, key, display);
    }

    let tokens: Vec<&str> = sym.split_whitespace().collect();
    let is_option_cat = cat_upper.contains("OPTION") || cat_upper == "OPT";

    if tokens.len() >= 4 {
        let last_upper = tokens[tokens.len() - 1].to_ascii_uppercase();
        if matches!(last_upper.as_str(), "C" | "P" | "CALL" | "PUT") {
            let cp = if last_upper.starts_with('C') {
                "CALL"
            } else {
                "PUT"
            }
            .to_string();
            let underlying = tokens[0].to_ascii_uppercase();
            let exp = tokens[1].to_ascii_uppercase();
            let strike = tokens[2].trim_end_matches(".0");
            let display = format!("{} {} {} {}", underlying, exp, strike, cp);
            let key = format!("OPT:{}:{}:{}:{}", underlying, exp, strike, cp);
            return (AssetType::Option, cp, 100.0, key, display);
        }
    }

    if is_option_cat {
        let upper = sym.to_ascii_uppercase();
        let cp = if upper.ends_with(" C") || upper.ends_with(" CALL") {
            "CALL"
        } else {
            "PUT"
        }
        .to_string();
        let key = format!("OPT:{}", upper.replace(' ', ":"));
        return (AssetType::Option, cp, 100.0, key, upper);
    }

    let clean = sym.to_ascii_uppercase();
    (
        AssetType::Stock,
        "STOCK".to_string(),
        1.0,
        format!("STK:{}", clean),
        clean,
    )
}

fn find_col(headers: &[String], names: &[&str]) -> Option<usize> {
    headers.iter().position(|h| {
        let u = h.trim().to_ascii_uppercase();
        names.iter().any(|n| u == *n)
    })
}

pub fn parse_ibkr_csv(
    raw_csv: &str,
    account_id: &str,
) -> Result<ThinkorswimParseResult, String> {
    let rows = parse_csv_rows(raw_csv);
    let mut fills: Vec<GenericBrokerFill> = Vec::new();
    let mut section_found = String::new();

    // Mode 1: IBKR Activity Statement (`Trades,Header,...` / `Trades,Data,Order,...`)
    let mut activity_headers: Option<Vec<String>> = None;
    for (idx, row) in rows.iter().enumerate() {
        if row.len() >= 3
            && row[0].eq_ignore_ascii_case("Trades")
            && row[1].eq_ignore_ascii_case("Header")
        {
            activity_headers = Some(row.clone());
            section_found = "IBKR Activity Statement (Trades)".to_string();
            continue;
        }
        if let Some(ref headers) = activity_headers {
            if row.len() >= 3 && row[0].eq_ignore_ascii_case("Trades") {
                if !row[1].eq_ignore_ascii_case("Data") {
                    continue;
                }
                // Skip SubTotal / Total rows
                let discriminator = row.get(2).map(|s| s.trim()).unwrap_or("");
                if discriminator.eq_ignore_ascii_case("SubTotal")
                    || discriminator.eq_ignore_ascii_case("Total")
                {
                    continue;
                }
                if let Some(fill) = extract_ibkr_row(headers, row, idx) {
                    fills.push(fill);
                }
            }
        }
    }

    // Mode 2: IBKR Flex Query / Flat Trade Confirmation CSV
    if fills.is_empty() {
        let mut flat_headers: Option<Vec<String>> = None;
        for (idx, row) in rows.iter().enumerate() {
            if flat_headers.is_none() {
                let has_sym = find_col(row, &["SYMBOL", "UNDERLYINGSYMBOL"]).is_some();
                let has_qty = find_col(row, &["QUANTITY", "QTY"]).is_some();
                let has_price =
                    find_col(row, &["T. PRICE", "TRADEPRICE", "PRICE", "EXECUTIONPRICE"]).is_some();
                let has_dt = find_col(
                    row,
                    &["DATE/TIME", "DATETIME", "TRADEDATE", "DATE"],
                )
                .is_some();
                if has_sym && has_qty && has_price && has_dt {
                    flat_headers = Some(row.clone());
                    section_found = "IBKR Flex Query CSV".to_string();
                }
                continue;
            }
            if let Some(ref headers) = flat_headers {
                if let Some(fill) = extract_ibkr_row(headers, row, idx) {
                    fills.push(fill);
                }
            }
        }
    }

    if fills.is_empty() {
        return Err(
            "No valid trade fills found in IBKR CSV. Ensure the export includes the Trades section or Flex Trade Confirmations."
                .to_string(),
        );
    }

    Ok(group_fills_flat_to_flat(
        fills,
        account_id,
        "ibkr",
        section_found,
    ))
}

fn extract_ibkr_row(
    headers: &[String],
    row: &[String],
    source_order: usize,
) -> Option<GenericBrokerFill> {
    let sym_idx = find_col(headers, &["SYMBOL"])?;
    let dt_idx = find_col(headers, &["DATE/TIME", "DATETIME", "TRADEDATE", "DATE"])?;
    let qty_idx = find_col(headers, &["QUANTITY", "QTY"])?;
    let price_idx = find_col(headers, &["T. PRICE", "TRADEPRICE", "PRICE", "EXECUTIONPRICE"])?;
    let comm_idx = find_col(headers, &["COMM/FEE", "IBCOMMISSION", "COMMISSION", "COMM"]);
    let asset_idx = find_col(headers, &["ASSET CATEGORY", "ASSETCLASS", "ASSET CLASS"]);
    let side_idx = find_col(headers, &["BUY/SELL", "SIDE"]);

    let raw_sym = row.get(sym_idx)?.trim();
    if raw_sym.is_empty() || raw_sym.eq_ignore_ascii_case("Total") {
        return None;
    }

    let raw_dt = row.get(dt_idx)?.trim();
    let executed_at = parse_ibkr_datetime(raw_dt)?;

    let signed_qty = parse_num(row.get(qty_idx).map(String::as_str));
    if signed_qty.abs() < 1e-9 {
        return None;
    }
    let side = if let Some(s_idx) = side_idx {
        let s_val = row
            .get(s_idx)
            .map(|s| s.trim().to_ascii_uppercase())
            .unwrap_or_default();
        if s_val.starts_with("SELL") || s_val == "SLD" || s_val == "S" {
            "SELL".to_string()
        } else if s_val.starts_with("BUY") || s_val == "BOT" || s_val == "B" {
            "BUY".to_string()
        } else if signed_qty >= 0.0 {
            "BUY".to_string()
        } else {
            "SELL".to_string()
        }
    } else if signed_qty >= 0.0 {
        "BUY".to_string()
    } else {
        "SELL".to_string()
    };

    let quantity = signed_qty.abs();
    let price = parse_num(row.get(price_idx).map(String::as_str)).abs();
    let commission = comm_idx
        .map(|i| parse_num(row.get(i).map(String::as_str)).abs())
        .unwrap_or(0.0);
    let asset_cat = asset_idx
        .and_then(|i| row.get(i))
        .map(String::as_str)
        .unwrap_or("");

    let (asset_type, contract_type, multiplier, instrument_key, display_symbol) =
        normalize_ibkr_instrument(raw_sym, asset_cat);

    let fill_hash = sha256_hex(&format!(
        "ibkr|{}|{}|{}|{:.6}|{:.6}|{:.4}|{}",
        executed_at, instrument_key, side, quantity, price, commission, source_order
    ));

    Some(GenericBrokerFill {
        executed_at,
        side,
        quantity,
        price,
        commission,
        asset_type,
        contract_type,
        multiplier,
        instrument_key,
        display_symbol,
        fill_hash,
        source_order,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ibkr_activity_statement_options_and_stocks() {
        let csv = "\
Statement,Header,Field Name,Field Value
Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L
Trades,Data,Order,Equity and Index Options,USD,SPY 15DEC26 698 P,\"2026-12-15, 10:49:44\",2,2.20,2.60,-440,-1.30,441.30,0
Trades,Data,Order,Equity and Index Options,USD,SPY 15DEC26 698 P,\"2026-12-15, 11:05:10\",-2,2.80,2.60,560,-1.30,-441.30,117.40
Trades,SubTotal,,Equity and Index Options,USD,SPY 15DEC26 698 P,,0,,,120,-2.60,0,117.40
Trades,Data,Order,Stocks,USD,NVDA,\"2026-12-15, 13:00:00\",10,140.00,141.00,-1400,-1.00,1401,0
Trades,Data,Order,Stocks,USD,NVDA,\"2026-12-15, 13:30:00\",-10,142.50,141.00,1425,-1.00,-1401,23.00
";
        let res = parse_ibkr_csv(csv, "acc_1").expect("should parse IBKR Activity Statement");
        assert_eq!(res.total_fills, 4);
        assert_eq!(res.closed_trades.len(), 2);
        assert_eq!(res.incomplete_positions.len(), 0);

        let opt = res
            .closed_trades
            .iter()
            .find(|t| t.contract_type == "PUT")
            .expect("option trade");
        assert_eq!(opt.symbol, "SPY 15DEC26 698 PUT");
        assert_eq!(opt.dte, Some(0));
        assert_eq!(opt.gross_pnl, 120.0);
        assert_eq!(opt.fees, 2.6);
        assert_eq!(opt.net_pnl, 117.4);

        let stk = res
            .closed_trades
            .iter()
            .find(|t| t.contract_type == "STOCK")
            .expect("stock trade");
        assert_eq!(stk.symbol, "NVDA");
        assert_eq!(stk.gross_pnl, 25.0);
        assert_eq!(stk.fees, 2.0);
        assert_eq!(stk.net_pnl, 23.0);
    }
}
