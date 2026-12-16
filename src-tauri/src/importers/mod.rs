pub mod chartrecap;
pub mod flat_to_flat;
pub mod ibkr;
pub mod tastytrade;
pub mod thinkorswim;

use serde::Serialize;
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ImportSourceFormat {
    Thinkorswim,
    Chartrecap,
    Ibkr,
    Tastytrade,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AssetType {
    Stock,
    Option,
}

pub fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

/// Parses CSV text into a 2D vector of trimmed cell strings, handling BOM, quotes, and CRLF.
pub fn parse_csv_rows(raw_text: &str) -> Vec<Vec<String>> {
    let text = raw_text.strip_prefix('\u{FEFF}').unwrap_or(raw_text);
    let chars: Vec<char> = text.chars().collect();
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut cell = String::new();
    let mut in_quotes = false;
    let mut i = 0;

    while i < chars.len() {
        let ch = chars[i];
        let next = chars.get(i + 1).copied();

        if in_quotes {
            if ch == '"' && next == Some('"') {
                cell.push('"');
                i += 2;
                continue;
            } else if ch == '"' {
                in_quotes = false;
            } else {
                cell.push(ch);
            }
            i += 1;
            continue;
        }

        match ch {
            '"' => in_quotes = true,
            ',' => {
                row.push(cell.trim().to_string());
                cell.clear();
            }
            '\r' if next == Some('\n') => {
                row.push(cell.trim().to_string());
                rows.push(std::mem::take(&mut row));
                cell.clear();
                i += 2;
                continue;
            }
            '\n' | '\r' => {
                row.push(cell.trim().to_string());
                rows.push(std::mem::take(&mut row));
                cell.clear();
            }
            _ => cell.push(ch),
        }
        i += 1;
    }

    if !cell.is_empty() || !row.is_empty() {
        row.push(cell.trim().to_string());
        rows.push(row);
    }

    rows
}

/// Scans all CSV rows to auto-detect thinkorswim, IBKR, Tastytrade, or ChartRecap format.
pub fn detect_csv_format(raw_csv: &str) -> Result<ImportSourceFormat, String> {
    let rows = parse_csv_rows(raw_csv);
    for row in &rows {
        let upper: Vec<String> = row.iter().map(|c| c.to_ascii_uppercase()).collect();
        // 1. thinkorswim
        if upper
            .iter()
            .any(|c| c == "ACCOUNT TRADE HISTORY" || c == "FILLED ORDERS")
        {
            return Ok(ImportSourceFormat::Thinkorswim);
        }
        if upper.iter().any(|c| c == "EXEC TIME")
            && upper.iter().any(|c| c == "SIDE")
            && upper.iter().any(|c| c == "SYMBOL")
            && upper.iter().any(|c| c == "PRICE")
        {
            return Ok(ImportSourceFormat::Thinkorswim);
        }

        // 2. IBKR Activity Statement (`Trades,Header,...`) or Flex Query (`T. Price` / `IBCommission` / `AssetClass`)
        if upper.len() >= 3 && upper[0] == "TRADES" && upper[1] == "HEADER" {
            return Ok(ImportSourceFormat::Ibkr);
        }
        if upper.iter().any(|c| c == "SYMBOL")
            && (upper.iter().any(|c| c == "T. PRICE" || c == "TRADEPRICE")
                || upper.iter().any(|c| c == "COMM/FEE" || c == "IBCOMMISSION")
                || upper.iter().any(|c| c == "ASSET CATEGORY" || c == "ASSETCLASS"))
        {
            return Ok(ImportSourceFormat::Ibkr);
        }

        // 3. Tastytrade Transactions CSV (`Date`, `Type`, `Action`/`Sub Type`, `Instrument Type`, `Symbol`)
        if upper.iter().any(|c| c == "DATE")
            && upper.iter().any(|c| c == "TYPE")
            && upper.iter().any(|c| c == "INSTRUMENT TYPE")
            && upper.iter().any(|c| c == "SYMBOL")
            && upper.iter().any(|c| c == "ACTION" || c == "SUB TYPE")
        {
            return Ok(ImportSourceFormat::Tastytrade);
        }
    }

    for row in rows.iter().take(50) {
        if chartrecap::is_chartrecap_headers(row) {
            return Ok(ImportSourceFormat::Chartrecap);
        }
    }

    Err("Unrecognized CSV format. Expected thinkorswim, Interactive Brokers (IBKR), Tastytrade, or ChartRecap CSV.".to_string())
}
