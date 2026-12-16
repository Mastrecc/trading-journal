import crypto from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { disciplineFlags, trades } from "@/db/schema";
import { evaluateTradeDiscipline } from "@/lib/discipline";
import { getTradeDateKey } from "@/lib/metrics";

/**
 * Recomputes discipline_flags cleanly for all trades on the given account & dateKeys (YYYY-MM-DD).
 * Deletes stale flags for affected trades and inserts fresh evaluated flags in a single transaction.
 */
export function syncDisciplineFlagsForDays(
  accountId: string,
  dateKeys: string[]
): void {
  const uniqueDates = new Set(dateKeys.filter(Boolean));
  if (uniqueDates.size === 0) return;

  const accountTrades = db
    .select()
    .from(trades)
    .where(eq(trades.accountId, accountId))
    .all();

  if (accountTrades.length === 0) return;

  // Sort chronologically so priorAccountPlannedRisks only looks at trades opened before each trade
  accountTrades.sort((a, b) => a.openedAt.localeCompare(b.openedAt));

  const tradesByDay = new Map<string, typeof accountTrades>();
  for (const t of accountTrades) {
    const key = getTradeDateKey(t);
    const list = tradesByDay.get(key) ?? [];
    list.push(t);
    tradesByDay.set(key, list);
  }

  const affectedTrades = accountTrades.filter((t) =>
    uniqueDates.has(getTradeDateKey(t))
  );
  if (affectedTrades.length === 0) return;

  const affectedIds = affectedTrades.map((t) => t.id);
  const now = new Date().toISOString();

  const newRows: (typeof disciplineFlags.$inferInsert)[] = [];

  for (const trade of affectedTrades) {
    const dayKey = getTradeDateKey(trade);
    const sameDayTrades = tradesByDay.get(dayKey) ?? [trade];

    const priorRisks = accountTrades
      .filter(
        (other) =>
          other.id !== trade.id &&
          other.openedAt <= trade.openedAt &&
          other.plannedRisk != null &&
          other.plannedRisk > 0
      )
      .map((other) => other.plannedRisk as number);

    const evaluated = evaluateTradeDiscipline(trade, {
      sameDayTrades,
      priorAccountPlannedRisks: priorRisks,
    });

    for (const flag of evaluated) {
      newRows.push({
        id: `flg_${crypto.randomUUID().slice(0, 12)}`,
        tradeId: trade.id,
        code: flag.code,
        severity: flag.severity,
        message: flag.message,
        createdAt: now,
      });
    }
  }

  db.transaction((tx) => {
    tx.delete(disciplineFlags)
      .where(inArray(disciplineFlags.tradeId, affectedIds))
      .run();

    if (newRows.length > 0) {
      tx.insert(disciplineFlags).values(newRows).run();
    }
  });
}
