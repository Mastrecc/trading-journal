use std::collections::HashMap;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::metrics::parse_json_string_array;
use crate::models::{
    Account, ChartSnapshot, CoachReview, DisciplineFlag, ExecutionFill, PlaybookSetup, Trade,
    TradeAiReview,
};

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TradeFilterParams {
    pub account_id: Option<String>,
    pub symbol: Option<String>,
    pub side: Option<String>,
    pub setup_id: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub flagged_only: Option<bool>,
    pub tag: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TradeWithRelations {
    #[serde(flatten)]
    pub trade: Trade,
    pub account: Option<Account>,
    pub setup: Option<PlaybookSetup>,
    pub snapshots: Vec<ChartSnapshot>,
    pub flags: Vec<DisciplineFlag>,
    pub fills: Vec<ExecutionFill>,
    pub ai_review: Option<TradeAiReview>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoachReviewPublic {
    pub id: String,
    pub account_id: String,
    pub period_type: String,
    pub period_start: String,
    pub period_end: String,
    pub mindset_score: i64,
    pub emotional_diagnosis: String,
    pub behavioral_leaks: Vec<String>,
    pub strengths: Vec<String>,
    pub action_plan: Vec<String>,
    pub trade_count: i64,
    pub net_pnl_snapshot: f64,
    pub model: String,
    pub created_at: String,
}

impl From<CoachReview> for CoachReviewPublic {
    fn from(r: CoachReview) -> Self {
        Self {
            id: r.id,
            account_id: r.account_id,
            period_type: r.period_type,
            period_start: r.period_start,
            period_end: r.period_end,
            mindset_score: r.mindset_score,
            emotional_diagnosis: r.emotional_diagnosis,
            behavioral_leaks: parse_json_string_array(Some(&r.behavioral_leaks)),
            strengths: parse_json_string_array(Some(&r.strengths)),
            action_plan: parse_json_string_array(Some(&r.action_plan)),
            trade_count: r.trade_count,
            net_pnl_snapshot: r.net_pnl_snapshot,
            model: r.model,
            created_at: r.created_at,
        }
    }
}

fn map_trade_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Trade> {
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
}

pub fn query_accounts(conn: &Connection) -> Result<Vec<Account>, rusqlite::Error> {
    let mut stmt = conn.prepare(
        "SELECT id, name, broker, account_type, initial_balance, created_at FROM accounts ORDER BY created_at ASC",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok(Account {
                id: row.get(0)?,
                name: row.get(1)?,
                broker: row.get(2)?,
                account_type: row.get::<_, Option<String>>(3)?.unwrap_or_else(|| "GENERAL".to_string()),
                initial_balance: row.get(4)?,
                created_at: row.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn query_playbooks(conn: &Connection) -> Result<Vec<PlaybookSetup>, rusqlite::Error> {
    let mut stmt = conn.prepare(
        "SELECT id, name, description, color, rules, target_r, session_window, created_at
         FROM playbook_setups ORDER BY name ASC",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok(PlaybookSetup {
                id: row.get(0)?,
                name: row.get(1)?,
                description: row.get(2)?,
                color: row.get(3)?,
                rules: row.get(4)?,
                target_r: row.get(5)?,
                session_window: row.get(6)?,
                created_at: row.get(7)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn query_filtered_trades(
    conn: &Connection,
    filters: &TradeFilterParams,
) -> Result<Vec<TradeWithRelations>, rusqlite::Error> {
    let mut stmt = conn.prepare(
        "SELECT id, account_id, setup_id, symbol, side, contract_type, dte, opened_at, closed_at,
                gross_pnl, fees, entry_price, exit_price, quantity, planned_risk, notes,
                tags, mistakes, self_setup_grade, emotion_tag, import_hash, created_at
         FROM trades
         ORDER BY opened_at DESC",
    )?;
    let all_trades = stmt
        .query_map([], map_trade_row)?
        .collect::<Result<Vec<_>, _>>()?;

    let sym_filter = filters
        .symbol
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_uppercase);
    let side_filter = filters
        .side
        .as_deref()
        .filter(|&s| s == "LONG" || s == "SHORT");
    let setup_filter = filters
        .setup_id
        .as_deref()
        .filter(|&s| !s.is_empty() && s != "all");
    let acct_filter = filters
        .account_id
        .as_deref()
        .filter(|&s| !s.is_empty() && s != "all");
    let from_filter = filters.from.as_deref().filter(|s| !s.is_empty());
    let to_filter = filters
        .to
        .as_deref()
        .filter(|s| !s.is_empty())
        .map(|s| format!("{}T23:59:59.999Z", s));

    let sim_account_ids: std::collections::HashSet<String> = if acct_filter.is_none() {
        query_accounts(conn)?
            .into_iter()
            .filter(|a| a.account_type.eq_ignore_ascii_case("SIM"))
            .map(|a| a.id)
            .collect()
    } else {
        std::collections::HashSet::new()
    };

    let base_filtered: Vec<Trade> = all_trades
        .into_iter()
        .filter(|t| {
            if let Some(a) = acct_filter {
                if t.account_id != a {
                    return false;
                }
            } else if sim_account_ids.contains(&t.account_id) {
                return false;
            }
            if let Some(ref sym) = sym_filter {
                if !t.symbol.to_ascii_uppercase().contains(sym) {
                    return false;
                }
            }
            if let Some(sd) = side_filter {
                if t.side != sd {
                    return false;
                }
            }
            if let Some(stp) = setup_filter {
                if t.setup_id.as_deref() != Some(stp) {
                    return false;
                }
            }
            if let Some(from) = from_filter {
                if t.opened_at.as_str() < from {
                    return false;
                }
            }
            if let Some(ref to) = to_filter {
                if t.opened_at.as_str() > to.as_str() {
                    return false;
                }
            }
            true
        })
        .collect();

    if base_filtered.is_empty() {
        return Ok(Vec::new());
    }

    let account_map: HashMap<String, Account> = query_accounts(conn)?
        .into_iter()
        .map(|a| (a.id.clone(), a))
        .collect();
    let setup_map: HashMap<String, PlaybookSetup> = query_playbooks(conn)?
        .into_iter()
        .map(|s| (s.id.clone(), s))
        .collect();

    let mut snap_map: HashMap<String, Vec<ChartSnapshot>> = HashMap::new();
    {
        let mut s_stmt = conn.prepare(
            "SELECT id, trade_id, file_path, stage, timeframe, created_at FROM chart_snapshots ORDER BY created_at ASC",
        )?;
        let snaps = s_stmt.query_map([], |row| {
            Ok(ChartSnapshot {
                id: row.get(0)?,
                trade_id: row.get(1)?,
                file_path: row.get(2)?,
                stage: row.get(3)?,
                timeframe: row.get(4)?,
                created_at: row.get(5)?,
            })
        })?;
        for s in snaps.flatten() {
            snap_map.entry(s.trade_id.clone()).or_default().push(s);
        }
    }

    let mut flag_map: HashMap<String, Vec<DisciplineFlag>> = HashMap::new();
    {
        let mut f_stmt = conn.prepare(
            "SELECT id, trade_id, code, severity, message, created_at FROM discipline_flags",
        )?;
        let flags = f_stmt.query_map([], |row| {
            Ok(DisciplineFlag {
                id: row.get(0)?,
                trade_id: row.get(1)?,
                code: row.get(2)?,
                severity: row.get(3)?,
                message: row.get(4)?,
                created_at: row.get(5)?,
            })
        })?;
        for f in flags.flatten() {
            flag_map.entry(f.trade_id.clone()).or_default().push(f);
        }
    }

    let mut fill_map: HashMap<String, Vec<ExecutionFill>> = HashMap::new();
    {
        let mut fi_stmt = conn.prepare(
            "SELECT id, trade_id, executed_at, side, quantity, price, commission, fill_hash
             FROM execution_fills ORDER BY executed_at ASC",
        )?;
        let fills = fi_stmt.query_map([], |row| {
            Ok(ExecutionFill {
                id: row.get(0)?,
                trade_id: row.get(1)?,
                executed_at: row.get(2)?,
                side: row.get(3)?,
                quantity: row.get(4)?,
                price: row.get(5)?,
                commission: row.get(6)?,
                fill_hash: row.get(7)?,
            })
        })?;
        for fi in fills.flatten() {
            fill_map.entry(fi.trade_id.clone()).or_default().push(fi);
        }
    }

    let mut review_map: HashMap<String, TradeAiReview> = HashMap::new();
    {
        let mut r_stmt = conn.prepare(
            "SELECT id, trade_id, model, grade, score, structure_read, entry_quality,
                    playbook_alignment, before_after_narrative, actionable_takeaway, snapshot_count, created_at
             FROM trade_ai_reviews",
        )?;
        let reviews = r_stmt.query_map([], |row| {
            Ok(TradeAiReview {
                id: row.get(0)?,
                trade_id: row.get(1)?,
                model: row.get(2)?,
                grade: row.get(3)?,
                score: row.get(4)?,
                structure_read: row.get(5)?,
                entry_quality: row.get(6)?,
                playbook_alignment: row.get(7)?,
                before_after_narrative: row.get(8)?,
                actionable_takeaway: row.get(9)?,
                snapshot_count: row.get(10)?,
                created_at: row.get(11)?,
            })
        })?;
        for rev in reviews.flatten() {
            review_map.insert(rev.trade_id.clone(), rev);
        }
    }

    let tag_filter = filters
        .tag
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);

    let enriched = base_filtered
        .into_iter()
        .map(|t| {
            let account = account_map.get(&t.account_id).cloned();
            let setup = t
                .setup_id
                .as_deref()
                .and_then(|sid| setup_map.get(sid))
                .cloned();
            let snapshots = snap_map.remove(&t.id).unwrap_or_default();
            let flags = flag_map.remove(&t.id).unwrap_or_default();
            let fills = fill_map.remove(&t.id).unwrap_or_default();
            let ai_review = review_map.remove(&t.id);
            TradeWithRelations {
                trade: t,
                account,
                setup,
                snapshots,
                flags,
                fills,
                ai_review,
            }
        })
        .filter(|tw| {
            if filters.flagged_only.unwrap_or(false)
                && !tw
                    .flags
                    .iter()
                    .any(|f| f.severity == "ALERT" || f.severity == "WARN")
            {
                return false;
            }
            if let Some(ref q) = tag_filter {
                let mut all_tags = parse_json_string_array(tw.trade.tags.as_deref());
                all_tags.extend(parse_json_string_array(tw.trade.mistakes.as_deref()));
                if !all_tags.iter().any(|item| item.to_ascii_lowercase().contains(q)) {
                    return false;
                }
            }
            true
        })
        .collect();

    Ok(enriched)
}

pub fn query_trade_detail(
    conn: &Connection,
    trade_id: &str,
) -> Result<Option<TradeWithRelations>, rusqlite::Error> {
    let trade_opt = conn
        .query_row(
            "SELECT id, account_id, setup_id, symbol, side, contract_type, dte, opened_at, closed_at,
                    gross_pnl, fees, entry_price, exit_price, quantity, planned_risk, notes,
                    tags, mistakes, self_setup_grade, emotion_tag, import_hash, created_at
             FROM trades WHERE id = ?1",
            params![trade_id],
            map_trade_row,
        )
        .optional()?;

    let Some(trade) = trade_opt else {
        return Ok(None);
    };

    let account = conn
        .query_row(
            "SELECT id, name, broker, account_type, initial_balance, created_at FROM accounts WHERE id = ?1",
            params![trade.account_id],
            |row| {
                Ok(Account {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    broker: row.get(2)?,
                    account_type: row.get::<_, Option<String>>(3)?.unwrap_or_else(|| "GENERAL".to_string()),
                    initial_balance: row.get(4)?,
                    created_at: row.get(5)?,
                })
            },
        )
        .optional()?;

    let setup = match trade.setup_id.as_deref() {
        Some(sid) => conn
            .query_row(
                "SELECT id, name, description, color, rules, target_r, session_window, created_at
                 FROM playbook_setups WHERE id = ?1",
                params![sid],
                |row| {
                    Ok(PlaybookSetup {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        description: row.get(2)?,
                        color: row.get(3)?,
                        rules: row.get(4)?,
                        target_r: row.get(5)?,
                        session_window: row.get(6)?,
                        created_at: row.get(7)?,
                    })
                },
            )
            .optional()?,
        None => None,
    };

    let mut s_stmt = conn.prepare(
        "SELECT id, trade_id, file_path, stage, timeframe, created_at
         FROM chart_snapshots WHERE trade_id = ?1 ORDER BY created_at ASC",
    )?;
    let snapshots = s_stmt
        .query_map(params![trade_id], |row| {
            Ok(ChartSnapshot {
                id: row.get(0)?,
                trade_id: row.get(1)?,
                file_path: row.get(2)?,
                stage: row.get(3)?,
                timeframe: row.get(4)?,
                created_at: row.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut f_stmt = conn.prepare(
        "SELECT id, trade_id, code, severity, message, created_at
         FROM discipline_flags WHERE trade_id = ?1",
    )?;
    let flags = f_stmt
        .query_map(params![trade_id], |row| {
            Ok(DisciplineFlag {
                id: row.get(0)?,
                trade_id: row.get(1)?,
                code: row.get(2)?,
                severity: row.get(3)?,
                message: row.get(4)?,
                created_at: row.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut fi_stmt = conn.prepare(
        "SELECT id, trade_id, executed_at, side, quantity, price, commission, fill_hash
         FROM execution_fills WHERE trade_id = ?1 ORDER BY executed_at ASC",
    )?;
    let fills = fi_stmt
        .query_map(params![trade_id], |row| {
            Ok(ExecutionFill {
                id: row.get(0)?,
                trade_id: row.get(1)?,
                executed_at: row.get(2)?,
                side: row.get(3)?,
                quantity: row.get(4)?,
                price: row.get(5)?,
                commission: row.get(6)?,
                fill_hash: row.get(7)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let ai_review = conn
        .query_row(
            "SELECT id, trade_id, model, grade, score, structure_read, entry_quality,
                    playbook_alignment, before_after_narrative, actionable_takeaway, snapshot_count, created_at
             FROM trade_ai_reviews WHERE trade_id = ?1",
            params![trade_id],
            |row| {
                Ok(TradeAiReview {
                    id: row.get(0)?,
                    trade_id: row.get(1)?,
                    model: row.get(2)?,
                    grade: row.get(3)?,
                    score: row.get(4)?,
                    structure_read: row.get(5)?,
                    entry_quality: row.get(6)?,
                    playbook_alignment: row.get(7)?,
                    before_after_narrative: row.get(8)?,
                    actionable_takeaway: row.get(9)?,
                    snapshot_count: row.get(10)?,
                    created_at: row.get(11)?,
                })
            },
        )
        .optional()?;

    Ok(Some(TradeWithRelations {
        trade,
        account,
        setup,
        snapshots,
        flags,
        fills,
        ai_review,
    }))
}

pub fn query_coach_reviews(
    conn: &Connection,
    account_id: Option<&str>,
    period_type: Option<&str>,
) -> Result<Vec<CoachReviewPublic>, rusqlite::Error> {
    let mut stmt = conn.prepare(
        "SELECT id, account_id, period_type, period_start, period_end, mindset_score,
                emotional_diagnosis, behavioral_leaks, strengths, action_plan,
                trade_count, net_pnl_snapshot, model, created_at
         FROM coach_reviews
         ORDER BY period_start DESC, created_at DESC",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok(CoachReview {
                id: row.get(0)?,
                account_id: row.get(1)?,
                period_type: row.get(2)?,
                period_start: row.get(3)?,
                period_end: row.get(4)?,
                mindset_score: row.get(5)?,
                emotional_diagnosis: row.get(6)?,
                behavioral_leaks: row.get(7)?,
                strengths: row.get(8)?,
                action_plan: row.get(9)?,
                trade_count: row.get(10)?,
                net_pnl_snapshot: row.get(11)?,
                model: row.get(12)?,
                created_at: row.get(13)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let acct_f = account_id.filter(|&s| !s.is_empty() && s != "all");
    let period_f = period_type.filter(|&s| s == "DAILY" || s == "WEEKLY");

    Ok(rows
        .into_iter()
        .filter(|r| {
            if let Some(a) = acct_f {
                if r.account_id != a {
                    return false;
                }
            }
            if let Some(p) = period_f {
                if r.period_type != p {
                    return false;
                }
            }
            true
        })
        .map(CoachReviewPublic::from)
        .collect())
}
