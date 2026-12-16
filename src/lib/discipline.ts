import type { DisciplineFlag, Trade } from "@/types/trading";
import { calculateNetPnl, getTradeEffectiveDate } from "@/lib/metrics";

export type DisciplineFlagCode =
  | "MISSING_PLANNED_RISK"
  | "MISSING_SETUP"
  | "RISK_BREACH"
  | "OVERSIZING"
  | "REVENGE_TRADE"
  | "OVERTRADING_DAY";

export interface EvaluatedFlag {
  code: DisciplineFlagCode;
  severity: DisciplineFlag["severity"];
  message: string;
}

export interface DisciplineEvaluationContext {
  /** All trades on the same account and date, sorted chronologically */
  sameDayTrades: Pick<
    Trade,
    "id" | "openedAt" | "closedAt" | "grossPnl" | "fees" | "plannedRisk" | "setupId"
  >[];
  /** Planned risk values from prior trades on this account (excluding current trade) */
  priorAccountPlannedRisks: number[];
}

export const REVENGE_WINDOW_MINUTES = 15;
export const OVERTRADING_DAY_THRESHOLD = 6;
export const OVERSIZING_MULTIPLIER = 1.5;
export const OVERSIZING_MIN_HISTORY = 3;
export const RISK_BREACH_MULTIPLIER = 1.15;

export function evaluateTradeDiscipline(
  trade: Pick<
    Trade,
    "id" | "openedAt" | "closedAt" | "grossPnl" | "fees" | "plannedRisk" | "setupId"
  >,
  context: DisciplineEvaluationContext
): EvaluatedFlag[] {
  const flags: EvaluatedFlag[] = [];
  const netPnl = calculateNetPnl(trade.grossPnl, trade.fees);

  // 1. MISSING_PLANNED_RISK (INFO)
  if (trade.plannedRisk == null || trade.plannedRisk <= 0) {
    flags.push({
      code: "MISSING_PLANNED_RISK",
      severity: "INFO",
      message: "No planned risk (1R) recorded; R-multiple cannot be computed.",
    });
  }

  // 2. MISSING_SETUP (INFO)
  if (!trade.setupId) {
    flags.push({
      code: "MISSING_SETUP",
      severity: "INFO",
      message: "Trade is not linked to a Playbook setup.",
    });
  }

  // 3. RISK_BREACH (ALERT)
  if (
    trade.plannedRisk != null &&
    trade.plannedRisk > 0 &&
    netPnl < 0 &&
    Math.abs(netPnl) > trade.plannedRisk * RISK_BREACH_MULTIPLIER
  ) {
    const rLoss = (Math.abs(netPnl) / trade.plannedRisk).toFixed(2);
    flags.push({
      code: "RISK_BREACH",
      severity: "ALERT",
      message: `Loss (-${rLoss}R) exceeded planned 1R risk ($${trade.plannedRisk.toFixed(2)}) by more than 15%.`,
    });
  }

  // 4. OVERSIZING (ALERT)
  if (
    trade.plannedRisk != null &&
    trade.plannedRisk > 0 &&
    context.priorAccountPlannedRisks.length >= OVERSIZING_MIN_HISTORY
  ) {
    const avgRisk =
      context.priorAccountPlannedRisks.reduce((sum, r) => sum + r, 0) /
      context.priorAccountPlannedRisks.length;
    if (avgRisk > 0 && trade.plannedRisk > avgRisk * OVERSIZING_MULTIPLIER) {
      flags.push({
        code: "OVERSIZING",
        severity: "ALERT",
        message: `Planned risk ($${trade.plannedRisk.toFixed(2)}) is ${(
          trade.plannedRisk / avgRisk
        ).toFixed(1)}x above your account average ($${avgRisk.toFixed(2)}).`,
      });
    }
  }

  // 5. REVENGE_TRADE (ALERT) - opened within 15m after closing a losing trade
  const tradeOpenMs = new Date(trade.openedAt).getTime();
  if (!Number.isNaN(tradeOpenMs)) {
    const recentLoser = context.sameDayTrades.find((other) => {
      if (other.id === trade.id) return false;
      const otherNet = calculateNetPnl(other.grossPnl, other.fees);
      if (otherNet >= 0) return false;
      const otherEndMs = new Date(getTradeEffectiveDate(other)).getTime();
      if (Number.isNaN(otherEndMs)) return false;
      const diffMinutes = (tradeOpenMs - otherEndMs) / (1000 * 60);
      return diffMinutes >= 0 && diffMinutes <= REVENGE_WINDOW_MINUTES;
    });

    if (recentLoser) {
      const otherEndMs = new Date(getTradeEffectiveDate(recentLoser)).getTime();
      const mins = Math.max(0, Math.round((tradeOpenMs - otherEndMs) / 60000));
      flags.push({
        code: "REVENGE_TRADE",
        severity: "ALERT",
        message: `Opened ${mins}m after closing a losing trade (within ${REVENGE_WINDOW_MINUTES}m cooldown window).`,
      });
    }
  }

  // 6. OVERTRADING_DAY (WARN) - 6th or later trade on the same day
  const sortedDay = [...context.sameDayTrades].sort((a, b) =>
    a.openedAt.localeCompare(b.openedAt)
  );
  const dayPosition = sortedDay.findIndex((t) => t.id === trade.id) + 1;
  if (dayPosition >= OVERTRADING_DAY_THRESHOLD) {
    flags.push({
      code: "OVERTRADING_DAY",
      severity: "WARN",
      message: `Trade #${dayPosition} of the day (exceeds ${OVERTRADING_DAY_THRESHOLD - 1}-trade daily soft limit).`,
    });
  }

  return flags;
}

export interface DisciplinePulseSummary {
  totalTrades: number;
  cleanTradeCount: number;
  cleanTradeRate: number;
  alertCount: number;
  warnCount: number;
  infoCount: number;
  topCodes: { code: string; count: number; severity: DisciplineFlag["severity"] }[];
}

export function computeDisciplinePulse(
  tradeList: { id: string; flags?: DisciplineFlag[] }[]
): DisciplinePulseSummary {
  if (tradeList.length === 0) {
    return {
      totalTrades: 0,
      cleanTradeCount: 0,
      cleanTradeRate: 100,
      alertCount: 0,
      warnCount: 0,
      infoCount: 0,
      topCodes: [],
    };
  }

  let cleanTradeCount = 0;
  let alertCount = 0;
  let warnCount = 0;
  let infoCount = 0;
  const codeCounts = new Map<
    string,
    { code: string; count: number; severity: DisciplineFlag["severity"] }
  >();

  for (const t of tradeList) {
    const flags = t.flags ?? [];
    const hasAlert = flags.some((f) => f.severity === "ALERT");
    if (!hasAlert) cleanTradeCount++;

    for (const f of flags) {
      if (f.severity === "ALERT") alertCount++;
      else if (f.severity === "WARN") warnCount++;
      else infoCount++;

      const existing = codeCounts.get(f.code);
      if (existing) {
        existing.count += 1;
      } else {
        codeCounts.set(f.code, {
          code: f.code,
          count: 1,
          severity: f.severity,
        });
      }
    }
  }

  const topCodes = Array.from(codeCounts.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 4);

  return {
    totalTrades: tradeList.length,
    cleanTradeCount,
    cleanTradeRate: Number(
      ((cleanTradeCount / tradeList.length) * 100).toFixed(1)
    ),
    alertCount,
    warnCount,
    infoCount,
    topCodes,
  };
}
