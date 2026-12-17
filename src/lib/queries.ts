import { and, asc, desc, eq, gte, inArray, like, lte, notInArray } from "drizzle-orm";
import { db } from "@/db";
import {
  accounts,
  chartSnapshots,
  disciplineFlags,
  executionFills,
  playbookSetups,
  tradeAiReviews,
  trades,
} from "@/db/schema";
import { ensureSeeded } from "@/db/seed";
import type {
  Account,
  PlaybookSetup,
  TradeWithRelations,
} from "@/types/trading";
import { parseJsonStringArray } from "@/lib/validations/trade";

export interface TradeFilterParams {
  accountId?: string;
  symbol?: string;
  side?: string;
  setupId?: string;
  from?: string;
  to?: string;
  flaggedOnly?: boolean;
  tag?: string;
}

export async function getJournalContext(): Promise<{
  accounts: Account[];
  setups: PlaybookSetup[];
}> {
  await ensureSeeded();
  const [accountRows, setupRows] = await Promise.all([
    db.select().from(accounts).orderBy(asc(accounts.createdAt)),
    db.select().from(playbookSetups).orderBy(asc(playbookSetups.name)),
  ]);
  return { accounts: accountRows, setups: setupRows };
}

export async function getFilteredTrades(
  filters: TradeFilterParams = {}
): Promise<TradeWithRelations[]> {
  await ensureSeeded();

  const conditions = [];
  if (filters.accountId && filters.accountId !== "all") {
    conditions.push(eq(trades.accountId, filters.accountId));
  } else {
    const simAccounts = await db
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.accountType, "SIM"));
    if (simAccounts.length > 0) {
      conditions.push(
        notInArray(
          trades.accountId,
          simAccounts.map((a) => a.id)
        )
      );
    }
  }
  if (filters.symbol?.trim()) {
    conditions.push(like(trades.symbol, `%${filters.symbol.trim().toUpperCase()}%`));
  }
  if (filters.side === "LONG" || filters.side === "SHORT") {
    conditions.push(eq(trades.side, filters.side));
  }
  if (filters.setupId && filters.setupId !== "all") {
    conditions.push(eq(trades.setupId, filters.setupId));
  }
  if (filters.from) {
    conditions.push(gte(trades.openedAt, filters.from));
  }
  if (filters.to) {
    conditions.push(lte(trades.openedAt, `${filters.to}T23:59:59.999Z`));
  }

  const rows = await db
    .select()
    .from(trades)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(trades.openedAt));

  if (rows.length === 0) return [];

  const tradeIds = rows.map((r) => r.id);
  const [snapshots, flags, reviews, allAccounts, allSetups] = await Promise.all([
    db
      .select()
      .from(chartSnapshots)
      .where(inArray(chartSnapshots.tradeId, tradeIds)),
    db
      .select()
      .from(disciplineFlags)
      .where(inArray(disciplineFlags.tradeId, tradeIds)),
    db
      .select()
      .from(tradeAiReviews)
      .where(inArray(tradeAiReviews.tradeId, tradeIds)),
    db.select().from(accounts),
    db.select().from(playbookSetups),
  ]);

  const accountMap = new Map(allAccounts.map((a) => [a.id, a]));
  const setupMap = new Map(allSetups.map((s) => [s.id, s]));
  const snapshotMap = new Map<string, typeof snapshots>();
  const flagMap = new Map<string, typeof flags>();
  const reviewMap = new Map(reviews.map((r) => [r.tradeId, r]));

  for (const snap of snapshots) {
    const existing = snapshotMap.get(snap.tradeId) ?? [];
    existing.push(snap);
    snapshotMap.set(snap.tradeId, existing);
  }

  for (const flag of flags) {
    const existing = flagMap.get(flag.tradeId) ?? [];
    existing.push(flag);
    flagMap.set(flag.tradeId, existing);
  }

  const enriched = rows.map((t) => ({
    ...t,
    account: accountMap.get(t.accountId) ?? null,
    setup: t.setupId ? setupMap.get(t.setupId) ?? null : null,
    snapshots: snapshotMap.get(t.id) ?? [],
    flags: flagMap.get(t.id) ?? [],
    aiReview: reviewMap.get(t.id) ?? null,
  }));

  let filtered = enriched;

  if (filters.flaggedOnly) {
    filtered = filtered.filter((t) =>
      (t.flags ?? []).some((f) => f.severity === "ALERT" || f.severity === "WARN")
    );
  }

  if (filters.tag?.trim()) {
    const q = filters.tag.trim().toLowerCase();
    filtered = filtered.filter((t) => {
      const allTags = [
        ...parseJsonStringArray(t.tags),
        ...parseJsonStringArray(t.mistakes),
      ];
      return allTags.some((item) => item.toLowerCase().includes(q));
    });
  }

  return filtered;
}

export async function getTradeById(
  id: string
): Promise<TradeWithRelations | null> {
  await ensureSeeded();
  const [trade] = await db.select().from(trades).where(eq(trades.id, id));
  if (!trade) return null;

  const [accountRows, setupRows, snapshots, flags, fills, reviews] =
    await Promise.all([
      db.select().from(accounts).where(eq(accounts.id, trade.accountId)),
      trade.setupId
        ? db
            .select()
            .from(playbookSetups)
            .where(eq(playbookSetups.id, trade.setupId))
        : Promise.resolve([]),
      db.select().from(chartSnapshots).where(eq(chartSnapshots.tradeId, id)),
      db.select().from(disciplineFlags).where(eq(disciplineFlags.tradeId, id)),
      db.select().from(executionFills).where(eq(executionFills.tradeId, id)),
      db.select().from(tradeAiReviews).where(eq(tradeAiReviews.tradeId, id)),
    ]);

  return {
    ...trade,
    account: accountRows[0] ?? null,
    setup: setupRows[0] ?? null,
    snapshots,
    flags,
    fills,
    aiReview: reviews[0] ?? null,
  };
}
