import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import {
  accounts,
  chartSnapshots,
  disciplineFlags,
  executionFills,
  playbookSetups,
  trades,
} from "@/db/schema";
import { syncDisciplineFlagsForDays } from "@/lib/discipline-store";
import { getTradeDateKey } from "@/lib/metrics";
import { deleteUploadedFile } from "@/lib/storage";
import { updateTradeSchema } from "@/lib/validations/trade";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const [trade] = await db.select().from(trades).where(eq(trades.id, id));

    if (!trade) {
      return NextResponse.json({ error: "Trade not found." }, { status: 404 });
    }

    const [accountRows, setupRows, snapshots, flags, fills] = await Promise.all([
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
    ]);

    return NextResponse.json({
      trade: {
        ...trade,
        account: accountRows[0] ?? null,
        setup: setupRows[0] ?? null,
        snapshots,
        flags,
        fills,
      },
    });
  } catch (error) {
    console.error("Failed to fetch trade detail:", error);
    return NextResponse.json(
      { error: "Failed to load trade." },
      { status: 500 }
    );
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const [existing] = await db.select().from(trades).where(eq(trades.id, id));

    if (!existing) {
      return NextResponse.json({ error: "Trade not found." }, { status: 404 });
    }

    const body = await request.json();
    const parsed = updateTradeSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid trade update" },
        { status: 400 }
      );
    }

    const data = parsed.data;
    const now = new Date().toISOString();

    const updatedFields: Partial<typeof trades.$inferInsert> = {};
    if (data.accountId !== undefined) updatedFields.accountId = data.accountId;
    if (data.setupId !== undefined) updatedFields.setupId = data.setupId || null;
    if (data.symbol !== undefined) updatedFields.symbol = data.symbol;
    if (data.side !== undefined) updatedFields.side = data.side;
    if (data.contractType !== undefined)
      updatedFields.contractType = data.contractType ?? null;
    if (data.dte !== undefined) updatedFields.dte = data.dte ?? null;
    if (data.openedAt !== undefined) updatedFields.openedAt = data.openedAt;
    if (data.closedAt !== undefined) updatedFields.closedAt = data.closedAt || null;
    if (data.grossPnl !== undefined) updatedFields.grossPnl = data.grossPnl;
    if (data.fees !== undefined) updatedFields.fees = data.fees;
    if (data.entryPrice !== undefined)
      updatedFields.entryPrice = data.entryPrice ?? null;
    if (data.exitPrice !== undefined)
      updatedFields.exitPrice = data.exitPrice ?? null;
    if (data.quantity !== undefined)
      updatedFields.quantity = data.quantity ?? null;
    if (data.plannedRisk !== undefined)
      updatedFields.plannedRisk = data.plannedRisk ?? null;
    if (data.notes !== undefined) updatedFields.notes = data.notes ?? null;
    if (data.tags !== undefined)
      updatedFields.tags =
        data.tags && data.tags.length > 0 ? JSON.stringify(data.tags) : null;
    if (data.mistakes !== undefined)
      updatedFields.mistakes =
        data.mistakes && data.mistakes.length > 0
          ? JSON.stringify(data.mistakes)
          : null;
    if (data.selfSetupGrade !== undefined)
      updatedFields.selfSetupGrade = data.selfSetupGrade ?? null;
    if (data.emotionTag !== undefined)
      updatedFields.emotionTag = data.emotionTag ?? null;

    db.transaction((tx) => {
      if (Object.keys(updatedFields).length > 0) {
        tx.update(trades).set(updatedFields).where(eq(trades.id, id)).run();
      }

      if (data.snapshots !== undefined) {
        tx.delete(chartSnapshots).where(eq(chartSnapshots.tradeId, id)).run();
        if (data.snapshots.length > 0) {
          tx.insert(chartSnapshots)
            .values(
              data.snapshots.map((snap) => ({
                id: `snp_${crypto.randomUUID().slice(0, 12)}`,
                tradeId: id,
                filePath: snap.filePath,
                stage: snap.stage,
                timeframe: snap.timeframe,
                createdAt: now,
              }))
            )
            .run();
        }
      }
    });

    const [updated] = await db.select().from(trades).where(eq(trades.id, id));
    const affectedDates = [getTradeDateKey(existing), getTradeDateKey(updated)];
    syncDisciplineFlagsForDays(existing.accountId, affectedDates);
    if (updated.accountId !== existing.accountId) {
      syncDisciplineFlagsForDays(updated.accountId, [getTradeDateKey(updated)]);
    }

    const [snapshots, flags] = await Promise.all([
      db.select().from(chartSnapshots).where(eq(chartSnapshots.tradeId, id)),
      db.select().from(disciplineFlags).where(eq(disciplineFlags.tradeId, id)),
    ]);

    return NextResponse.json({ trade: { ...updated, snapshots, flags } });
  } catch (error) {
    console.error("Failed to update trade:", error);
    return NextResponse.json(
      { error: "Failed to update trade." },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const [existing] = await db.select().from(trades).where(eq(trades.id, id));

    if (!existing) {
      return NextResponse.json({ error: "Trade not found." }, { status: 404 });
    }

    const snapshots = await db
      .select()
      .from(chartSnapshots)
      .where(eq(chartSnapshots.tradeId, id));

    await db.delete(trades).where(eq(trades.id, id));
    syncDisciplineFlagsForDays(existing.accountId, [getTradeDateKey(existing)]);

    await Promise.all(snapshots.map((s) => deleteUploadedFile(s.filePath)));

    return NextResponse.json({ deleted: true, id });
  } catch (error) {
    console.error("Failed to delete trade:", error);
    return NextResponse.json(
      { error: "Failed to delete trade." },
      { status: 500 }
    );
  }
}
