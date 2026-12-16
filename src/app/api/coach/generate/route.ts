import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { accounts, coachReviews } from "@/db/schema";
import { ensureSeeded } from "@/db/seed";
import { AiConfigError } from "@/lib/ai/chart-analyzer";
import { generateCoachReview } from "@/lib/ai/coach-analyzer";
import { getFilteredTrades } from "@/lib/queries";

const generateCoachSchema = z.object({
  accountId: z.string().trim().min(1, "Account is required"),
  periodType: z.enum(["DAILY", "WEEKLY"]),
  periodStart: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "periodStart must be YYYY-MM-DD"),
  periodEnd: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "periodEnd must be YYYY-MM-DD"),
  model: z.string().trim().optional(),
});

export async function POST(request: Request) {
  try {
    await ensureSeeded();
    const body = await request.json();
    const parsed = generateCoachSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid coach request payload",
        },
        { status: 400 }
      );
    }

    const { accountId, periodType, periodStart, periodEnd, model } =
      parsed.data;

    const [account] = await db
      .select()
      .from(accounts)
      .where(eq(accounts.id, accountId));

    if (!account) {
      return NextResponse.json(
        { error: "Selected account not found." },
        { status: 404 }
      );
    }

    const periodTrades = await getFilteredTrades({
      accountId,
      from: periodStart,
      to: periodEnd,
    });

    if (periodTrades.length === 0) {
      return NextResponse.json(
        {
          error: `No trades found between ${periodStart} and ${periodEnd} for this account.`,
          code: "NO_TRADES",
        },
        { status: 400 }
      );
    }

    const result = await generateCoachReview({
      periodType,
      periodStart,
      periodEnd,
      trades: periodTrades,
      initialBalance: account.initialBalance,
      requestedModel: model,
    });

    const now = new Date().toISOString();
    const record: typeof coachReviews.$inferInsert = {
      id: `cch_${crypto.randomUUID().slice(0, 12)}`,
      accountId,
      periodType,
      periodStart,
      periodEnd,
      mindsetScore: result.review.mindsetScore,
      emotionalDiagnosis: result.review.emotionalDiagnosis,
      behavioralLeaks: JSON.stringify(result.review.behavioralLeaks),
      strengths: JSON.stringify(result.review.strengths),
      actionPlan: JSON.stringify(result.review.actionPlan),
      tradeCount: periodTrades.length,
      netPnlSnapshot: result.netPnlSnapshot,
      model: result.model,
      createdAt: now,
    };

    db.transaction((tx) => {
      tx.delete(coachReviews)
        .where(
          and(
            eq(coachReviews.accountId, accountId),
            eq(coachReviews.periodType, periodType),
            eq(coachReviews.periodStart, periodStart),
            eq(coachReviews.periodEnd, periodEnd)
          )
        )
        .run();
      tx.insert(coachReviews).values(record).run();
    });

    return NextResponse.json(
      {
        review: {
          ...record,
          behavioralLeaks: result.review.behavioralLeaks,
          strengths: result.review.strengths,
          actionPlan: result.review.actionPlan,
        },
      },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof AiConfigError) {
      return NextResponse.json(
        { error: error.message, code: "MISSING_API_KEY" },
        { status: 503 }
      );
    }
    console.error("Failed to generate coach review:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to generate AI coaching review.",
      },
      { status: 500 }
    );
  }
}
