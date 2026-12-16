import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { and, desc, eq, gte, inArray, like, lte } from "drizzle-orm";
import { db } from "@/db";
import {
  accounts,
  chartSnapshots,
  disciplineFlags,
  playbookSetups,
  trades,
} from "@/db/schema";
import { ensureSeeded } from "@/db/seed";
import { syncDisciplineFlagsForDays } from "@/lib/discipline-store";
import { getTradeDateKey, inferDteFromSymbol } from "@/lib/metrics";
import { createTradeSchema } from "@/lib/validations/trade";

export async function GET(request: Request) {
  try {
    await ensureSeeded();
    const { searchParams } = new URL(request.url);
    const accountId = searchParams.get("accountId");
    const symbol = searchParams.get("symbol")?.trim().toUpperCase();
    const side = searchParams.get("side");
    const setupId = searchParams.get("setupId");
    const from = searchParams.get("from");
    const to = searchParams.get("to");

    const conditions = [];
    if (accountId && accountId !== "all") {
      conditions.push(eq(trades.accountId, accountId));
    }
    if (symbol) {
      conditions.push(like(trades.symbol, `%${symbol}%`));
    }
    if (side === "LONG" || side === "SHORT") {
      conditions.push(eq(trades.side, side));
    }
    if (setupId && setupId !== "all") {
      conditions.push(eq(trades.setupId, setupId));
    }
    if (from) {
      conditions.push(gte(trades.openedAt, from));
    }
    if (to) {
      conditions.push(lte(trades.openedAt, `${to}T23:59:59.999Z`));
    }

    const rows = await db
      .select()
      .from(trades)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(trades.openedAt));

    if (rows.length === 0) {
      return NextResponse.json({ trades: [] });
    }

    const tradeIds = rows.map((r) => r.id);
    const [snapshots, flags, allAccounts, allSetups] = await Promise.all([
      db
        .select()
        .from(chartSnapshots)
        .where(inArray(chartSnapshots.tradeId, tradeIds)),
      db
        .select()
        .from(disciplineFlags)
        .where(inArray(disciplineFlags.tradeId, tradeIds)),
      db.select().from(accounts),
      db.select().from(playbookSetups),
    ]);

    const accountMap = new Map(allAccounts.map((a) => [a.id, a]));
    const setupMap = new Map(allSetups.map((s) => [s.id, s]));
    const snapshotMap = new Map<string, typeof snapshots>();
    const flagMap = new Map<string, typeof flags>();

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
    }));

    return NextResponse.json({ trades: enriched });
  } catch (error) {
    console.error("Failed to fetch trades:", error);
    return NextResponse.json(
      { error: "Failed to load trades." },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    await ensureSeeded();
    const body = await request.json();
    const parsed = createTradeSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid trade payload" },
        { status: 400 }
      );
    }

    const data = parsed.data;
    const now = new Date().toISOString();
    const tradeId = `trd_${crypto.randomUUID().slice(0, 12)}`;

    const newTrade = {
      id: tradeId,
      accountId: data.accountId,
      setupId: data.setupId || null,
      symbol: data.symbol,
      side: data.side,
      contractType: data.contractType ?? null,
      dte:
        data.dte !== undefined
          ? data.dte
          : data.contractType === "STOCK"
          ? null
          : inferDteFromSymbol(data.symbol, data.openedAt),
      openedAt: data.openedAt,
      closedAt: data.closedAt || null,
      grossPnl: data.grossPnl,
      fees: data.fees,
      entryPrice: data.entryPrice ?? null,
      exitPrice: data.exitPrice ?? null,
      quantity: data.quantity ?? null,
      plannedRisk: data.plannedRisk ?? null,
      notes: data.notes ?? null,
      tags: data.tags && data.tags.length > 0 ? JSON.stringify(data.tags) : null,
      mistakes:
        data.mistakes && data.mistakes.length > 0
          ? JSON.stringify(data.mistakes)
          : null,
      selfSetupGrade: data.selfSetupGrade ?? null,
      emotionTag: data.emotionTag ?? null,
      createdAt: now,
    };

    const newSnapshots = data.snapshots.map((snap) => ({
      id: `snp_${crypto.randomUUID().slice(0, 12)}`,
      tradeId,
      filePath: snap.filePath,
      stage: snap.stage,
      timeframe: snap.timeframe,
      createdAt: now,
    }));

    db.transaction((tx) => {
      tx.insert(trades).values(newTrade).run();
      if (newSnapshots.length > 0) {
        tx.insert(chartSnapshots).values(newSnapshots).run();
      }
    });

    syncDisciplineFlagsForDays(newTrade.accountId, [getTradeDateKey(newTrade)]);

    const evaluatedFlags = await db
      .select()
      .from(disciplineFlags)
      .where(eq(disciplineFlags.tradeId, tradeId));

    return NextResponse.json(
      {
        trade: {
          ...newTrade,
          snapshots: newSnapshots,
          flags: evaluatedFlags,
        },
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("Failed to create trade:", error);
    return NextResponse.json(
      { error: "Failed to create trade." },
      { status: 500 }
    );
  }
}
