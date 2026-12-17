import { integer, sqliteTable, text, real } from "drizzle-orm/sqlite-core";

export const accounts = sqliteTable("accounts", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  broker: text("broker").notNull().default("thinkorswim"),
  accountType: text("account_type", {
    enum: ["OPTIONS", "STOCKS", "SIM", "GENERAL"],
  })
    .notNull()
    .default("GENERAL"),
  initialBalance: real("initial_balance").notNull().default(10000),
  createdAt: text("created_at").notNull(),
});

export const playbookSetups = sqliteTable("playbook_setups", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  color: text("color").notNull().default("#38bdf8"),
  rules: text("rules"), // JSON string[]
  targetR: real("target_r"),
  sessionWindow: text("session_window"),
  createdAt: text("created_at"),
});

export const trades = sqliteTable("trades", {
  id: text("id").primaryKey(),
  accountId: text("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  setupId: text("setup_id").references(() => playbookSetups.id, {
    onDelete: "set null",
  }),
  symbol: text("symbol").notNull(),
  side: text("side", { enum: ["LONG", "SHORT"] }).notNull(),
  contractType: text("contract_type", { enum: ["CALL", "PUT", "STOCK"] }),
  dte: integer("dte"),
  openedAt: text("opened_at").notNull(),
  closedAt: text("closed_at"),
  grossPnl: real("gross_pnl").notNull(),
  fees: real("fees").notNull().default(0),
  entryPrice: real("entry_price"),
  exitPrice: real("exit_price"),
  quantity: real("quantity"),
  plannedRisk: real("planned_risk"),
  notes: text("notes"),
  tags: text("tags"), // JSON string[]
  mistakes: text("mistakes"), // JSON string[]
  selfSetupGrade: text("self_setup_grade", {
    enum: ["EXCELLENT", "GOOD", "AVERAGE", "POOR", "BAD"],
  }),
  emotionTag: text("emotion_tag", {
    enum: [
      "CALM",
      "FOCUSED",
      "NERVOUS",
      "RUSHED",
      "FOMO",
      "REVENGE",
      "HESITANT",
      "IMPATIENT",
      "OVERCONFIDENT",
    ],
  }),
  importHash: text("import_hash"),
  createdAt: text("created_at").notNull(),
});

export const executionFills = sqliteTable("execution_fills", {
  id: text("id").primaryKey(),
  tradeId: text("trade_id")
    .notNull()
    .references(() => trades.id, { onDelete: "cascade" }),
  executedAt: text("executed_at").notNull(),
  side: text("side", { enum: ["BUY", "SELL"] }).notNull(),
  quantity: real("quantity").notNull(),
  price: real("price").notNull(),
  commission: real("commission").notNull().default(0),
  fillHash: text("fill_hash"),
});

export const chartSnapshots = sqliteTable("chart_snapshots", {
  id: text("id").primaryKey(),
  tradeId: text("trade_id")
    .notNull()
    .references(() => trades.id, { onDelete: "cascade" }),
  filePath: text("file_path").notNull(),
  stage: text("stage", { enum: ["CONTEXT", "ENTRY", "EXIT"] })
    .notNull()
    .default("ENTRY"),
  timeframe: text("timeframe").notNull().default("5m"),
  createdAt: text("created_at").notNull(),
});

export const disciplineFlags = sqliteTable("discipline_flags", {
  id: text("id").primaryKey(),
  tradeId: text("trade_id")
    .notNull()
    .references(() => trades.id, { onDelete: "cascade" }),
  code: text("code").notNull(),
  severity: text("severity", { enum: ["INFO", "WARN", "ALERT"] })
    .notNull()
    .default("WARN"),
  message: text("message").notNull(),
  createdAt: text("created_at").notNull(),
});

export const tradeAiReviews = sqliteTable("trade_ai_reviews", {
  id: text("id").primaryKey(),
  tradeId: text("trade_id")
    .notNull()
    .references(() => trades.id, { onDelete: "cascade" }),
  model: text("model").notNull(),
  grade: text("grade", { enum: ["A", "B", "C", "D", "F"] }).notNull(),
  score: integer("score").notNull(),
  structureRead: text("structure_read").notNull(),
  entryQuality: text("entry_quality").notNull(),
  playbookAlignment: text("playbook_alignment").notNull(),
  beforeAfterNarrative: text("before_after_narrative").notNull(),
  actionableTakeaway: text("actionable_takeaway").notNull(),
  snapshotCount: integer("snapshot_count").notNull().default(0),
  createdAt: text("created_at").notNull(),
});

export const coachReviews = sqliteTable("coach_reviews", {
  id: text("id").primaryKey(),
  accountId: text("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  periodType: text("period_type", { enum: ["DAILY", "WEEKLY"] }).notNull(),
  periodStart: text("period_start").notNull(),
  periodEnd: text("period_end").notNull(),
  mindsetScore: integer("mindset_score").notNull(),
  emotionalDiagnosis: text("emotional_diagnosis").notNull(),
  behavioralLeaks: text("behavioral_leaks").notNull(), // JSON string[]
  strengths: text("strengths").notNull(), // JSON string[]
  actionPlan: text("action_plan").notNull(), // JSON string[]
  tradeCount: integer("trade_count").notNull().default(0),
  netPnlSnapshot: real("net_pnl_snapshot").notNull().default(0),
  model: text("model").notNull(),
  createdAt: text("created_at").notNull(),
});
