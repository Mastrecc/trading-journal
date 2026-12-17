use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub name: String,
    pub broker: String,
    pub account_type: String, // "OPTIONS" | "STOCKS" | "SIM" | "GENERAL"
    pub initial_balance: f64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybookSetup {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub color: String,
    pub rules: Option<String>,
    pub target_r: Option<f64>,
    pub session_window: Option<String>,
    pub created_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Trade {
    pub id: String,
    pub account_id: String,
    pub setup_id: Option<String>,
    pub symbol: String,
    pub side: String, // "LONG" | "SHORT"
    pub contract_type: Option<String>, // "CALL" | "PUT" | "STOCK"
    pub dte: Option<i64>,
    pub opened_at: String,
    pub closed_at: Option<String>,
    pub gross_pnl: f64,
    pub fees: f64,
    pub entry_price: Option<f64>,
    pub exit_price: Option<f64>,
    pub quantity: Option<f64>,
    pub planned_risk: Option<f64>,
    pub notes: Option<String>,
    pub tags: Option<String>, // JSON Vec<String>
    pub mistakes: Option<String>, // JSON Vec<String>
    pub self_setup_grade: Option<String>,
    pub emotion_tag: Option<String>,
    pub import_hash: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionFill {
    pub id: String,
    pub trade_id: String,
    pub executed_at: String,
    pub side: String, // "BUY" | "SELL"
    pub quantity: f64,
    pub price: f64,
    pub commission: f64,
    pub fill_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartSnapshot {
    pub id: String,
    pub trade_id: String,
    pub file_path: String,
    pub stage: String, // "CONTEXT" | "ENTRY" | "EXIT"
    pub timeframe: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisciplineFlag {
    pub id: String,
    pub trade_id: String,
    pub code: String,
    pub severity: String, // "INFO" | "WARN" | "ALERT"
    pub message: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TradeAiReview {
    pub id: String,
    pub trade_id: String,
    pub model: String,
    pub grade: String,
    pub score: i64,
    pub structure_read: String,
    pub entry_quality: String,
    pub playbook_alignment: String,
    pub before_after_narrative: String,
    pub actionable_takeaway: String,
    pub snapshot_count: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoachReview {
    pub id: String,
    pub account_id: String,
    pub period_type: String, // "DAILY" | "WEEKLY"
    pub period_start: String,
    pub period_end: String,
    pub mindset_score: i64,
    pub emotional_diagnosis: String,
    pub behavioral_leaks: String, // JSON Vec<String>
    pub strengths: String,        // JSON Vec<String>
    pub action_plan: String,      // JSON Vec<String>
    pub trade_count: i64,
    pub net_pnl_snapshot: f64,
    pub model: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardMetrics {
    pub trade_count: usize,
    pub win_count: usize,
    pub loss_count: usize,
    pub breakeven_count: usize,
    pub net_pnl: f64,
    pub gross_pnl: f64,
    pub total_fees: f64,
    pub win_rate: f64,
    pub profit_factor: Option<f64>,
    pub expectancy: f64,
    pub avg_win: f64,
    pub avg_loss: f64,
    pub avg_r: Option<f64>,
    pub max_drawdown: f64,
    pub current_balance: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EquityCurvePoint {
    pub index: usize,
    pub date: String,
    pub label: String,
    pub trade_id: String,
    pub symbol: String,
    pub net_pnl: f64,
    pub cumulative_pnl: f64,
    pub equity: f64,
    pub drawdown: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyPnlSummary {
    pub date: String,
    pub net_pnl: f64,
    pub trade_count: usize,
    pub wins: usize,
    pub losses: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeeklyPnlSummary {
    pub week_start: String,
    pub week_end: String,
    pub net_pnl: f64,
    pub trade_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupPerformanceRow {
    pub setup_id: Option<String>,
    pub name: String,
    pub description: Option<String>,
    pub color: String,
    pub target_r: Option<f64>,
    pub session_window: Option<String>,
    pub rules: Vec<String>,
    pub metrics: DashboardMetrics,
}
