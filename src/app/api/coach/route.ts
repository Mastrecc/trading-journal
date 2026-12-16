import { NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { coachReviews } from "@/db/schema";
import { ensureSeeded } from "@/db/seed";
import { parseCoachJsonList } from "@/lib/ai/coach-analyzer";

export async function GET(request: Request) {
  try {
    await ensureSeeded();
    const { searchParams } = new URL(request.url);
    const accountId = searchParams.get("accountId");
    const periodType = searchParams.get("periodType");

    const conditions = [];
    if (accountId && accountId !== "all") {
      conditions.push(eq(coachReviews.accountId, accountId));
    }
    if (periodType === "DAILY" || periodType === "WEEKLY") {
      conditions.push(eq(coachReviews.periodType, periodType));
    }

    const rows = await db
      .select()
      .from(coachReviews)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(coachReviews.periodStart), desc(coachReviews.createdAt));

    const reviews = rows.map((r) => ({
      ...r,
      behavioralLeaks: parseCoachJsonList(r.behavioralLeaks),
      strengths: parseCoachJsonList(r.strengths),
      actionPlan: parseCoachJsonList(r.actionPlan),
    }));

    return NextResponse.json({ reviews });
  } catch (error) {
    console.error("Failed to fetch coach reviews:", error);
    return NextResponse.json(
      { error: "Failed to load coach reviews." },
      { status: 500 }
    );
  }
}
