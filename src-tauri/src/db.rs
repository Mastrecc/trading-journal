use std::collections::HashSet;
use std::path::Path;
use std::sync::Mutex;
use chrono::Utc;
use rusqlite::{params, Connection};
use thiserror::Error;
use uuid::Uuid;

pub const CURRENT_SCHEMA_VERSION: i32 = 2;

#[derive(Debug, Error)]
pub enum DbError {
    #[error("SQLite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("Serialization error: {0}")]
    Json(#[from] serde_json::Error),
}

pub struct DbState(pub Mutex<Connection>);

pub fn init_db(db_path: &Path) -> Result<Connection, DbError> {
    let mut conn = Connection::open(db_path)?;
    configure_connection(&conn)?;
    migrate(&mut conn)?;
    ensure_seeded(&mut conn)?;
    Ok(conn)
}

pub fn init_in_memory_db() -> Result<Connection, DbError> {
    let mut conn = Connection::open_in_memory()?;
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    migrate(&mut conn)?;
    ensure_seeded(&mut conn)?;
    Ok(conn)
}

fn configure_connection(conn: &Connection) -> Result<(), DbError> {
    conn.execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
        PRAGMA busy_timeout = 5000;
        ",
    )?;
    Ok(())
}

fn migrate(conn: &mut Connection) -> Result<(), DbError> {
    let version: i32 = conn.query_row("PRAGMA user_version;", [], |row| row.get(0))?;

    if version < 1 {
        let tx = conn.transaction()?;
        tx.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS accounts (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                broker TEXT NOT NULL DEFAULT 'thinkorswim',
                account_type TEXT NOT NULL DEFAULT 'GENERAL',
                initial_balance REAL NOT NULL DEFAULT 25000,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS playbook_setups (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT,
                color TEXT NOT NULL DEFAULT '#38bdf8',
                rules TEXT,
                target_r REAL,
                session_window TEXT,
                created_at TEXT
            );

            CREATE TABLE IF NOT EXISTS trades (
                id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                setup_id TEXT REFERENCES playbook_setups(id) ON DELETE SET NULL,
                symbol TEXT NOT NULL,
                side TEXT NOT NULL CHECK(side IN ('LONG', 'SHORT')),
                contract_type TEXT CHECK(contract_type IN ('CALL', 'PUT', 'STOCK')),
                dte INTEGER,
                opened_at TEXT NOT NULL,
                closed_at TEXT,
                gross_pnl REAL NOT NULL,
                fees REAL NOT NULL DEFAULT 0,
                entry_price REAL,
                exit_price REAL,
                quantity REAL,
                planned_risk REAL,
                notes TEXT,
                tags TEXT,
                mistakes TEXT,
                self_setup_grade TEXT CHECK(self_setup_grade IN ('EXCELLENT', 'GOOD', 'AVERAGE', 'POOR', 'BAD')),
                emotion_tag TEXT CHECK(emotion_tag IN ('CALM', 'FOCUSED', 'NERVOUS', 'RUSHED', 'FOMO', 'REVENGE', 'HESITANT', 'IMPATIENT', 'OVERCONFIDENT')),
                import_hash TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS execution_fills (
                id TEXT PRIMARY KEY,
                trade_id TEXT NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
                executed_at TEXT NOT NULL,
                side TEXT NOT NULL CHECK(side IN ('BUY', 'SELL')),
                quantity REAL NOT NULL,
                price REAL NOT NULL,
                commission REAL NOT NULL DEFAULT 0,
                fill_hash TEXT
            );

            CREATE TABLE IF NOT EXISTS chart_snapshots (
                id TEXT PRIMARY KEY,
                trade_id TEXT NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
                file_path TEXT NOT NULL,
                stage TEXT NOT NULL DEFAULT 'ENTRY' CHECK(stage IN ('CONTEXT', 'ENTRY', 'EXIT')),
                timeframe TEXT NOT NULL DEFAULT '5m',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS discipline_flags (
                id TEXT PRIMARY KEY,
                trade_id TEXT NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
                code TEXT NOT NULL,
                severity TEXT NOT NULL DEFAULT 'WARN' CHECK(severity IN ('INFO', 'WARN', 'ALERT')),
                message TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS trade_ai_reviews (
                id TEXT PRIMARY KEY,
                trade_id TEXT NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
                model TEXT NOT NULL,
                grade TEXT NOT NULL CHECK(grade IN ('A', 'B', 'C', 'D', 'F')),
                score INTEGER NOT NULL,
                structure_read TEXT NOT NULL,
                entry_quality TEXT NOT NULL,
                playbook_alignment TEXT NOT NULL,
                before_after_narrative TEXT NOT NULL,
                actionable_takeaway TEXT NOT NULL,
                snapshot_count INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS coach_reviews (
                id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                period_type TEXT NOT NULL CHECK(period_type IN ('DAILY', 'WEEKLY')),
                period_start TEXT NOT NULL,
                period_end TEXT NOT NULL,
                mindset_score INTEGER NOT NULL,
                emotional_diagnosis TEXT NOT NULL,
                behavioral_leaks TEXT NOT NULL,
                strengths TEXT NOT NULL,
                action_plan TEXT NOT NULL,
                trade_count INTEGER NOT NULL DEFAULT 0,
                net_pnl_snapshot REAL NOT NULL DEFAULT 0,
                model TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_trades_account_opened ON trades(account_id, opened_at);
            CREATE INDEX IF NOT EXISTS idx_trades_import_hash ON trades(account_id, import_hash);
            CREATE INDEX IF NOT EXISTS idx_fills_trade_id ON execution_fills(trade_id);
            CREATE INDEX IF NOT EXISTS idx_flags_trade_id ON discipline_flags(trade_id);
            ",
        )?;
        tx.pragma_update(None, "user_version", 1)?;
        tx.commit()?;
    }

    if version < 2 {
        let mut stmt = conn.prepare("PRAGMA table_info(accounts)")?;
        let has_account_type = stmt
            .query_map([], |row| row.get::<_, String>(1))?
            .filter_map(Result::ok)
            .any(|col| col == "account_type");
        drop(stmt);

        let tx = conn.transaction()?;
        if !has_account_type {
            tx.execute(
                "ALTER TABLE accounts ADD COLUMN account_type TEXT NOT NULL DEFAULT 'GENERAL'",
                [],
            )?;
        }
        tx.pragma_update(None, "user_version", CURRENT_SCHEMA_VERSION)?;
        tx.commit()?;
    }

    Ok(())
}

/// Clean initial seed for a fresh user installation:
/// - 1 default account (`Main Account`) if none exist
/// - 3 SPY intraday setups (idempotent by name)
/// - 0 trades, 0 snapshots, 0 private data
pub fn ensure_seeded(conn: &mut Connection) -> Result<(), DbError> {
    let account_count: i64 =
        conn.query_row("SELECT COUNT(*) FROM accounts", [], |r| r.get(0))?;

    let now = Utc::now().to_rfc3339();

    if account_count == 0 {
        conn.execute(
            "INSERT INTO accounts (id, name, broker, initial_balance, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params!["acc_default", "Main Account", "thinkorswim", 25000.0_f64, &now],
        )?;
    }

    let mut stmt = conn.prepare("SELECT name FROM playbook_setups")?;
    let existing_names: HashSet<String> = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .filter_map(Result::ok)
        .map(|s| s.trim().to_ascii_lowercase())
        .collect();
    drop(stmt);

    let default_setups = [
        (
            "Liquidity Sweep Reversal",
            "SPY 1m/5m reversal after sweeping prior high/low with rejection wick",
            "#f59e0b",
            2.5_f64,
            "09:30 - 11:30 EST",
            vec![
                "Barrido de máximo/mínimo previo con mecha de rechazo",
                "Confirmación de volumen/momentum en 1m",
                "Riesgo definido antes de entrar",
            ],
        ),
        (
            "ORB Breakout",
            "SPY 1m/5m Opening Range Breakout with volume expansion and clear room",
            "#38bdf8",
            2.0_f64,
            "09:35 - 11:00 EST",
            vec![
                "Ruptura limpia del rango de apertura",
                "Retesteo o expansión de volumen",
                "Espacio libre hacia siguiente nivel",
            ],
        ),
        (
            "VWAP Reclaim",
            "SPY 1m/5m pullback and reclaim of session VWAP with 5m structure aligned",
            "#22c55e",
            2.0_f64,
            "10:00 - 15:30 EST",
            vec![
                "Recuperación y cierre sobre/bajo VWAP",
                "Estructura alineada en 5m",
                "Stop detrás del swing previo",
            ],
        ),
    ];

    for (name, desc, color, target_r, window, rules) in default_setups {
        if !existing_names.contains(&name.to_ascii_lowercase()) {
            let rules_json = serde_json::to_string(&rules)?;
            conn.execute(
                "INSERT INTO playbook_setups (id, name, description, color, rules, target_r, session_window, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    Uuid::new_v4().to_string(),
                    name,
                    desc,
                    color,
                    rules_json,
                    target_r,
                    window,
                    &now
                ],
            )?;
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::queries::{query_filtered_trades, TradeFilterParams};

    #[test]
    fn isolates_account_pnl_and_excludes_sim_from_all_live() {
        let conn = init_in_memory_db().expect("init in-memory db");
        let now = "2026-12-16T15:00:00Z";

        conn.execute(
            "INSERT INTO accounts (id, name, broker, account_type, initial_balance, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params!["acc_opt", "Options SPY", "thinkorswim", "OPTIONS", 10000.0, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO accounts (id, name, broker, account_type, initial_balance, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params!["acc_sim", "Paper Sim", "Paper / Sim", "SIM", 50000.0, now],
        )
        .unwrap();

        conn.execute(
            "INSERT INTO trades (id, account_id, symbol, side, opened_at, closed_at, gross_pnl, fees, created_at)
             VALUES ('t_live', 'acc_opt', 'SPY', 'LONG', ?1, ?1, 250.0, 2.0, ?1)",
            params![now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO trades (id, account_id, symbol, side, opened_at, closed_at, gross_pnl, fees, created_at)
             VALUES ('t_sim', 'acc_sim', 'SPY', 'LONG', ?1, ?1, -500.0, 0.0, ?1)",
            params![now],
        )
        .unwrap();

        let all_live = query_filtered_trades(
            &conn,
            &TradeFilterParams {
                account_id: Some("all".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(all_live.len(), 1);
        assert_eq!(all_live[0].trade.id, "t_live");

        let sim_only = query_filtered_trades(
            &conn,
            &TradeFilterParams {
                account_id: Some("acc_sim".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(sim_only.len(), 1);
        assert_eq!(sim_only[0].trade.id, "t_sim");
    }
}
