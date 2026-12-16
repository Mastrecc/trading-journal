import type { InferSelectModel } from "drizzle-orm";
import type {
  accounts,
  playbookSetups,
  trades,
  executionFills,
  chartSnapshots,
  disciplineFlags,
  tradeAiReviews,
  coachReviews,
} from "@/db/schema";

export type Account = InferSelectModel<typeof accounts>;
export type PlaybookSetup = InferSelectModel<typeof playbookSetups>;
export type Trade = InferSelectModel<typeof trades>;
export type ExecutionFill = InferSelectModel<typeof executionFills>;
export type ChartSnapshot = InferSelectModel<typeof chartSnapshots>;
export type DisciplineFlag = InferSelectModel<typeof disciplineFlags>;
export type TradeAiReview = InferSelectModel<typeof tradeAiReviews>;
export type CoachReview = InferSelectModel<typeof coachReviews>;

export type EmotionTag = NonNullable<Trade["emotionTag"]>;
export type SelfSetupGrade = NonNullable<Trade["selfSetupGrade"]>;
export type ContractType = NonNullable<Trade["contractType"]>;

export type TradeSide = Trade["side"];
export type SnapshotStage = ChartSnapshot["stage"];

export interface TradeWithRelations extends Trade {
  account?: Account | null;
  setup?: PlaybookSetup | null;
  snapshots: ChartSnapshot[];
  flags?: DisciplineFlag[];
  fills?: ExecutionFill[];
  aiReview?: TradeAiReview | null;
}

export interface TradeComputed extends TradeWithRelations {
  netPnl: number;
  rMultiple: number | null;
}

export interface DashboardMetrics {
  tradeCount: number;
  winCount: number;
  lossCount: number;
  breakevenCount: number;
  netPnl: number;
  grossPnl: number;
  totalFees: number;
  winRate: number;
  profitFactor: number | null;
  expectancy: number;
  avgWin: number;
  avgLoss: number;
  avgR: number | null;
  maxDrawdown: number;
  currentBalance: number;
}

export interface EquityCurvePoint {
  index: number;
  date: string;
  label: string;
  tradeId: string;
  symbol: string;
  netPnl: number;
  cumulativePnl: number;
  equity: number;
  drawdown: number;
}

export interface DailyPnlSummary {
  date: string; // YYYY-MM-DD
  netPnl: number;
  tradeCount: number;
  wins: number;
  losses: number;
}

export interface SetupPerformanceRow {
  setupId: string | null;
  name: string;
  description: string | null;
  color: string;
  targetR: number | null;
  sessionWindow: string | null;
  rules: string[];
  metrics: DashboardMetrics;
}
