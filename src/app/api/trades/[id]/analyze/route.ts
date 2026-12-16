import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { tradeAiReviews } from "@/db/schema";
import {
  AiConfigError,
  AiInputError,
  analyzeTradeCharts,
} from "@/lib/ai/chart-analyzer";
import { getTradeById } from "@/lib/queries";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const trade = await getTradeById(id);

    if (!trade) {
      return NextResponse.json({ error: "Trade not found." }, { status: 404 });
    }

    let requestedModel: string | undefined;
    try {
      const body = await request.json();
      if (body && typeof body.model === "string") {
        requestedModel = body.model;
      }
    } catch {
      // Optional JSON body
    }

    const { model, review } = await analyzeTradeCharts(trade, requestedModel);
    const now = new Date().toISOString();

    const record: typeof tradeAiReviews.$inferInsert = {
      id: `air_${crypto.randomUUID().slice(0, 12)}`,
      tradeId: trade.id,
      model,
      grade: review.grade,
      score: review.score,
      structureRead: review.structureRead,
      entryQuality: review.entryQuality,
      playbookAlignment: review.playbookAlignment,
      beforeAfterNarrative: review.beforeAfterNarrative,
      actionableTakeaway: review.actionableTakeaway,
      snapshotCount: trade.snapshots.length,
      createdAt: now,
    };

    db.transaction((tx) => {
      tx.delete(tradeAiReviews).where(eq(tradeAiReviews.tradeId, trade.id)).run();
      tx.insert(tradeAiReviews).values(record).run();
    });

    return NextResponse.json({ review: record }, { status: 201 });
  } catch (error) {
    if (error instanceof AiConfigError) {
      return NextResponse.json(
        { error: error.message, code: "MISSING_API_KEY" },
        { status: 503 }
      );
    }
    if (error instanceof AiInputError) {
      return NextResponse.json(
        { error: error.message, code: "INVALID_INPUT" },
        { status: 400 }
      );
    }
    console.error("AI trade analysis failed:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to analyze trade charts with Gemini.",
      },
      { status: 500 }
    );
  }
}
