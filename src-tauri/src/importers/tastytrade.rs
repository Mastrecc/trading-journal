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

fn parse_tastytrade_datetime(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        return Some(dt.with_timezone(&Utc).to_rfc3339());
    }
    // Tastytrade often outputs `2026-12-15T10:49:44-0500` (offset without colon)
    if let Ok(dt) = DateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%z") {
        return Some(dt.with_timezone(&Utc).to_rfc3339());
    }
    let normalized = s.replace('T', " ");
    for fmt in [
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%m/%d/%Y %H:%M:%S",
        "%m/%d/%Y %H:%M",
    ] {
        if let Ok(ndt) = NaiveDateTime::parse_from_str(&normalized, fmt) {
            return Some(DateTime::<Utc>::from_naive_utc_and_offset(ndt, Utc).to_rfc3339());
        }
    }
    for fmt in ["%Y-%m-%d", "%m/%d/%Y"] {
        if let Ok(nd) = NaiveDate::parse_from_str(&normalized, fmt) {
            if let Some(ndt) = nd.and_hms_opt(14, 30, 0) {
                return Some(DateTime::<Utc>::from_naive_utc_and_offset(ndt, Utc).to_rfc3339());
            }
        }
    }
    None
}

fn find_col(headers: &[String], names: &[&str]) -> Option<usize> {
    headers.iter().position(|h| {
        let u = h.trim().to_ascii_uppercase();
        names.iter().any(|n| u == *n)
    })
}

fn normalize_tastytrade_instrument(
    raw_symbol: &str,
    inst_type: &str,
    call_or_put_col: &str,
) -> (AssetType, String, f64, String, String) {
    let sym = raw_symbol.trim();
    let type_upper = inst_type.trim().to_ascii_uppercase();

    if let Some((display, key, cp)) = parse_occ_option_symbol(sym) {
        return (AssetType::Option, cp, 100.0, key, display);
    }

    if type_upper.contains("OPTION") {
        let cp_upper = call_or_put_col.trim().to_ascii_uppercase();
        let cp = if cp_upper.starts_with('C') || sym.to_ascii_uppercase().contains(" CALL") {
            "CALL"
        } else {
            "PUT"
        }
        .to_string();
        let upper = sym.to_ascii_uppercase();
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

pub fn parse_tastytrade_csv(
    raw_csv: &str,
    account_id: &str,
) -> Result<ThinkorswimParseResult, String> {
    let rows = parse_csv_rows(raw_csv);
    let mut header_idx: Option<usize> = None;

    for (idx, row) in rows.iter().enumerate() {
        let has_date = find_col(row, &["DATE"]).is_some();
        let has_type = find_col(row, &["TYPE"]).is_some();
        let has_action = find_col(row, &["ACTION", "SUB TYPE"]).is_some();
        let has_symbol = find_col(row, &["SYMBOL"]).is_some();
        let has_inst = find_col(row, &["INSTRUMENT TYPE"]).is_some();
        if has_date && has_type && has_action && has_symbol && has_inst {
            header_idx = Some(idx);
            break;
        }
    }

    let Some(h_idx) = header_idx else {
        return Err("Tastytrade CSV header not found.".to_string());
    };

    let headers = &rows[h_idx];
    let date_col = find_col(headers, &["DATE"]).unwrap();
    let type_col = find_col(headers, &["TYPE"]).unwrap();
    let action_col = find_col(headers, &["ACTION", "SUB TYPE"]).unwrap();
    let sym_col = find_col(headers, &["SYMBOL"]).unwrap();
    let inst_col = find_col(headers, &["INSTRUMENT TYPE"]).unwrap();
    let qty_col = find_col(headers, &["QUANTITY"]).ok_or("Missing Quantity column")?;
    let price_col = find_col(headers, &["AVERAGE PRICE", "PRICE"]).ok_or("Missing Price column")?;
    let comm_col = find_col(headers, &["COMMISSIONS", "COMMISSION"]);
    let fees_col = find_col(headers, &["FEES"]);
    let cp_col = find_col(headers, &["CALL OR PUT"]);

    let mut fills: Vec<GenericBrokerFill> = Vec::new();

    for (idx, row) in rows.iter().enumerate().skip(h_idx + 1) {
        let row_type = row
            .get(type_col)
            .map(|s| s.trim().to_ascii_uppercase())
            .unwrap_or_default();
        if row_type != "TRADE" {
            continue;
        }

        let action = row
            .get(action_col)
            .map(|s| s.trim().to_ascii_uppercase())
            .unwrap_or_default();
        let side = if action.contains("BUY") {
            "BUY".to_string()
        } else if action.contains("SELL") {
            "SELL".to_string()
        } else {
            continue;
        };

        let raw_sym = row.get(sym_col).map(|s| s.trim()).unwrap_or("");
        if raw_sym.is_empty() {
            continue;
        }

        let raw_dt = row.get(date_col).map(|s| s.trim()).unwrap_or("");
        let Some(executed_at) = parse_tastytrade_datetime(raw_dt) else {
            continue;
        };

        let quantity = parse_num(row.get(qty_col).map(String::as_str)).abs();
        if quantity < 1e-9 {
            continue;
        }

        let inst_type = row.get(inst_col).map(|s| s.trim()).unwrap_or("");
        let cp_val = cp_col
            .and_then(|i| row.get(i))
            .map(String::as_str)
            .unwrap_or("");

        let (asset_type, contract_type, multiplier, instrument_key, display_symbol) =
            normalize_tastytrade_instrument(raw_sym, inst_type, cp_val);

        // Tastytrade Average Price for options is sometimes per-contract (e.g. -220.00) or per-share (2.20).
        // If option price > 50 and raw Value matches price * qty, keep per-share price by dividing by 100 when needed.
        let mut price = parse_num(row.get(price_col).map(String::as_str)).abs();
        if asset_type == AssetType::Option && price > 100.0 {
            // Tastytrade "Average Price" column in Transactions CSV is often already multiplied by 100 (e.g., -220.00 for $2.20)
            price /= 100.0;
        }

        let comm = comm_col
            .map(|i| parse_num(row.get(i).map(String::as_str)).abs())
            .unwrap_or(0.0);
        let fees = fees_col
            .map(|i| parse_num(row.get(i).map(String::as_str)).abs())
            .unwrap_or(0.0);
        let total_fee = comm + fees;

        let fill_hash = sha256_hex(&format!(
            "tastytrade|{}|{}|{}|{:.6}|{:.6}|{:.4}|{}",
            executed_at, instrument_key, side, quantity, price, total_fee, idx
        ));

        fills.push(GenericBrokerFill {
            executed_at,
            side,
            quantity,
            price,
            commission: total_fee,
            asset_type,
            contract_type,
            multiplier,
            instrument_key,
            display_symbol,
            fill_hash,
            source_order: idx,
        });
    }

    if fills.is_empty() {
        return Err("No valid Trade rows found in Tastytrade CSV.".to_string());
    }

    Ok(group_fills_flat_to_flat(
        fills,
        account_id,
        "tastytrade",
        "Tastytrade Transactions CSV".to_string(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tastytrade_options_and_fees() {
        let csv = "\
Date,Type,Action,Symbol,Instrument Type,Description,Value,Quantity,Average Price,Commissions,Fees,Multiplier,Underlying Symbol,Expiration Date,Strike Price,Call or Put
2026-12-15T10:49:44-0500,Trade,BUY_TO_OPEN,SPY   261215C00700000,Equity Option,Bought 2 SPY,-440.00,2,-220.00,-2.00,-0.28,100,SPY,12/15/26,700,CALL
2026-12-15T11:10:00-0500,Trade,SELL_TO_CLOSE,SPY   261215C00700000,Equity Option,Sold 2 SPY,560.00,2,280.00,0.00,-0.32,100,SPY,12/15/26,700,CALL
2026-12-15T12:00:00-0500,Money Movement,Deposit,,,ACH Deposit,1000.00,0,0,0,0,,,,
";
        let res = parse_tastytrade_csv(csv, "acc_1").expect("should parse Tastytrade CSV");
        assert_eq!(res.total_fills, 2);
        assert_eq!(res.closed_trades.len(), 1);
        let t = &res.closed_trades[0];
        assert_eq!(t.symbol, "SPY 15DEC26 700 CALL");
        assert_eq!(t.contract_type, "CALL");
        assert_eq!(t.dte, Some(0));
        assert_eq!(t.gross_pnl, 120.0);
        assert_eq!(t.fees, 2.6);
        assert_eq!(t.net_pnl, 117.4);
    }
}
