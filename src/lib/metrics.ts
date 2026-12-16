import type {
  DailyPnlSummary,
  DashboardMetrics,
  EquityCurvePoint,
  PlaybookSetup,
  SetupPerformanceRow,
  Trade,
} from "@/types/trading";
import { parseSetupRules } from "@/lib/validations/setup";

/**
 * Single source of truth for net P&L: grossPnl - fees.
 */
export function calculateNetPnl(grossPnl: number, fees: number = 0): number {
  return Number((grossPnl - fees).toFixed(2));
}

/**
 * Single source of truth for R-multiple.
 * Returns null if plannedRisk is missing or <= 0 to prevent division by zero.
 */
export function calculateRMultiple(
  netPnl: number,
  plannedRisk: number | null | undefined
): number | null {
  if (plannedRisk == null || plannedRisk <= 0) {
    return null;
  }
  return Number((netPnl / plannedRisk).toFixed(2));
}

export function getTradeEffectiveDate(
  trade: Pick<Trade, "openedAt" | "closedAt">
): string {
  return trade.closedAt || trade.openedAt;
}

export function getTradeDateKey(
  trade: Pick<Trade, "openedAt" | "closedAt">
): string {
  return getTradeEffectiveDate(trade).slice(0, 10);
}

export function computeDashboardMetrics(
  tradeList: Pick<
    Trade,
    "grossPnl" | "fees" | "plannedRisk" | "openedAt" | "closedAt"
  >[],
  initialBalance: number = 10000
): DashboardMetrics {
  if (tradeList.length === 0) {
    return {
      tradeCount: 0,
      winCount: 0,
      lossCount: 0,
      breakevenCount: 0,
      netPnl: 0,
      grossPnl: 0,
      totalFees: 0,
      winRate: 0,
      profitFactor: null,
      expectancy: 0,
      avgWin: 0,
      avgLoss: 0,
      avgR: null,
      maxDrawdown: 0,
      currentBalance: initialBalance,
    };
  }

  let totalGross = 0;
  let totalFees = 0;
  let totalNet = 0;
  let winCount = 0;
  let lossCount = 0;
  let breakevenCount = 0;
  let totalWinNet = 0;
  let totalLossAbs = 0;
  let rSum = 0;
  let rCount = 0;

  const sorted = [...tradeList].sort((a, b) =>
    getTradeEffectiveDate(a).localeCompare(getTradeEffectiveDate(b))
  );

  let equity = initialBalance;
  let peakEquity = initialBalance;
  let maxDrawdown = 0;

  for (const t of sorted) {
    const net = calculateNetPnl(t.grossPnl, t.fees);
    totalGross += t.grossPnl;
    totalFees += t.fees;
    totalNet += net;

    if (net > 0) {
      winCount++;
      totalWinNet += net;
    } else if (net < 0) {
      lossCount++;
      totalLossAbs += Math.abs(net);
    } else {
      breakevenCount++;
    }

    const r = calculateRMultiple(net, t.plannedRisk);
    if (r !== null) {
      rSum += r;
      rCount++;
    }

    equity += net;
    if (equity > peakEquity) {
      peakEquity = equity;
    }
    const dd = peakEquity - equity;
    if (dd > maxDrawdown) {
      maxDrawdown = dd;
    }
  }

  const tradeCount = tradeList.length;
  const decidedCount = winCount + lossCount;
  const winRate = decidedCount > 0 ? (winCount / decidedCount) * 100 : 0;

  let profitFactor: number | null = null;
  if (totalLossAbs > 0) {
    profitFactor = Number((totalWinNet / totalLossAbs).toFixed(2));
  } else if (totalWinNet > 0) {
    profitFactor = null; // Infinite (no losses) - handled in UI
  }

  const avgWin = winCount > 0 ? totalWinNet / winCount : 0;
  const avgLoss = lossCount > 0 ? -(totalLossAbs / lossCount) : 0;
  const expectancy = totalNet / tradeCount;
  const avgR = rCount > 0 ? Number((rSum / rCount).toFixed(2)) : null;

  return {
    tradeCount,
    winCount,
    lossCount,
    breakevenCount,
    netPnl: Number(totalNet.toFixed(2)),
    grossPnl: Number(totalGross.toFixed(2)),
    totalFees: Number(totalFees.toFixed(2)),
    winRate: Number(winRate.toFixed(1)),
    profitFactor,
    expectancy: Number(expectancy.toFixed(2)),
    avgWin: Number(avgWin.toFixed(2)),
    avgLoss: Number(avgLoss.toFixed(2)),
    avgR,
    maxDrawdown: Number(maxDrawdown.toFixed(2)),
    currentBalance: Number((initialBalance + totalNet).toFixed(2)),
  };
}

export function buildEquityCurve(
  tradeList: Pick<
    Trade,
    "id" | "symbol" | "grossPnl" | "fees" | "openedAt" | "closedAt"
  >[],
  initialBalance: number = 10000
): EquityCurvePoint[] {
  const sorted = [...tradeList].sort((a, b) =>
    getTradeEffectiveDate(a).localeCompare(getTradeEffectiveDate(b))
  );

  let cumulativePnl = 0;
  let peakEquity = initialBalance;

  return sorted.map((t, index) => {
    const netPnl = calculateNetPnl(t.grossPnl, t.fees);
    cumulativePnl = Number((cumulativePnl + netPnl).toFixed(2));
    const equity = Number((initialBalance + cumulativePnl).toFixed(2));
    if (equity > peakEquity) {
      peakEquity = equity;
    }
    const drawdown = Number((peakEquity - equity).toFixed(2));
    const date = getTradeEffectiveDate(t);

    return {
      index: index + 1,
      date,
      label: date.slice(5, 10),
      tradeId: t.id,
      symbol: t.symbol,
      netPnl,
      cumulativePnl,
      equity,
      drawdown,
    };
  });
}

export function buildDailyPnlMap(
  tradeList: Pick<Trade, "grossPnl" | "fees" | "openedAt" | "closedAt">[]
): Record<string, DailyPnlSummary> {
  const map: Record<string, DailyPnlSummary> = {};

  for (const t of tradeList) {
    const date = getTradeDateKey(t);
    const netPnl = calculateNetPnl(t.grossPnl, t.fees);
    if (!map[date]) {
      map[date] = {
        date,
        netPnl: 0,
        tradeCount: 0,
        wins: 0,
        losses: 0,
      };
    }
    map[date].netPnl = Number((map[date].netPnl + netPnl).toFixed(2));
    map[date].tradeCount += 1;
    if (netPnl > 0) map[date].wins += 1;
    else if (netPnl < 0) map[date].losses += 1;
  }

  return map;
}

const OPTION_MONTHS: Record<string, number> = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
};

/**
 * Infers Days To Expiration (DTE) from an option symbol (e.g. "SPY 15DEC26 698P")
 * and the trade's openedAt ISO timestamp. Returns null if not an option symbol.
 */
export function inferDteFromSymbol(
  symbol: string,
  openedAtIso: string
): number | null {
  const match = symbol
    .toUpperCase()
    .match(/\b(\d{2})([A-Z]{3})(\d{2})\b/);
  if (!match) return null;

  const [, ddStr, monStr, yyStr] = match;
  const mon = OPTION_MONTHS[monStr];
  if (!mon) return null;

  const expYear = 2000 + Number(yyStr);
  const expDateUtc = Date.UTC(expYear, mon - 1, Number(ddStr));

  const openDatePart = openedAtIso.slice(0, 10);
  const [oy, om, od] = openDatePart.split("-").map(Number);
  if (!oy || !om || !od) return null;
  const openDateUtc = Date.UTC(oy, om - 1, od);

  const diffDays = Math.round((expDateUtc - openDateUtc) / 86400000);
  return Math.max(0, diffDays);
}

export function computeSetupBreakdown(
  setups: PlaybookSetup[],
  tradeList: Pick<
    Trade,
    "setupId" | "grossPnl" | "fees" | "plannedRisk" | "openedAt" | "closedAt"
  >[]
): SetupPerformanceRow[] {
  const bySetup = new Map<string | null, typeof tradeList>();
  for (const t of tradeList) {
    const key = t.setupId ?? null;
    const list = bySetup.get(key) ?? [];
    list.push(t);
    bySetup.set(key, list);
  }

  const rows: SetupPerformanceRow[] = setups.map((setup) => {
    const group = bySetup.get(setup.id) ?? [];
    return {
      setupId: setup.id,
      name: setup.name,
      description: setup.description,
      color: setup.color,
      targetR: setup.targetR ?? null,
      sessionWindow: setup.sessionWindow ?? null,
      rules: parseSetupRules(setup.rules),
      metrics: computeDashboardMetrics(group, 0),
    };
  });

  const unassignedTrades = bySetup.get(null) ?? [];
  if (unassignedTrades.length > 0) {
    rows.push({
      setupId: null,
      name: "Unassigned (No Playbook)",
      description: "Trades executed without a linked playbook setup",
      color: "#64748b",
      targetR: null,
      sessionWindow: null,
      rules: [],
      metrics: computeDashboardMetrics(unassignedTrades, 0),
    });
  }

  return rows;
}
