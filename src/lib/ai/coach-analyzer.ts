import { Type } from "@google/genai";
import { z } from "zod";
import type { TradeWithRelations } from "@/types/trading";
import { generateStructuredJsonWithFallback } from "@/lib/ai/gemini-client";
import { parseJsonStringArray } from "@/lib/validations/trade";
import {
  calculateNetPnl,
  calculateRMultiple,
  computeDashboardMetrics,
  getTradeEffectiveDate,
} from "@/lib/metrics";

const coachReviewOutputSchema = z.object({
  mindsetScore: z.number().int().min(0).max(100),
  emotionalDiagnosis: z.string().min(1),
  behavioralLeaks: z.array(z.string().min(1)).min(1).max(6),
  strengths: z.array(z.string().min(1)).min(1).max(6),
  actionPlan: z.array(z.string().min(1)).min(1).max(6),
});

export type CoachReviewOutput = z.infer<typeof coachReviewOutputSchema>;

export function parseCoachJsonList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function formatHoldDuration(openedAt: string, closedAt: string | null): string {
  if (!closedAt) return "Open";
  const start = new Date(openedAt).getTime();
  const end = new Date(closedAt).getTime();
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return "Unknown";
  const totalSec = Math.round((end - start) / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export async function generateCoachReview(params: {
  periodType: "DAILY" | "WEEKLY";
  periodStart: string;
  periodEnd: string;
  trades: TradeWithRelations[];
  initialBalance?: number;
  requestedModel?: string;
}): Promise<{ model: string; netPnlSnapshot: number; review: CoachReviewOutput }> {
  const sorted = [...params.trades].sort((a, b) =>
    a.openedAt.localeCompare(b.openedAt)
  );
  const metrics = computeDashboardMetrics(sorted, params.initialBalance ?? 25000);

  // Streaks, risk compliance, emotion distribution, flag distribution
  let curWinStreak = 0;
  let maxWinStreak = 0;
  let curLossStreak = 0;
  let maxLossStreak = 0;
  let riskRecordedCount = 0;
  const emotionCounts: Record<string, number> = {};
  const flagCounts: Record<string, number> = {};
  const tagCounts: Record<string, number> = {};
  const mistakeCounts: Record<string, number> = {};
  const contractStats: Record<string, { count: number; netPnl: number }> = {};

  for (const t of sorted) {
    const net = calculateNetPnl(t.grossPnl, t.fees);
    if (net > 0) {
      curWinStreak++;
      curLossStreak = 0;
      if (curWinStreak > maxWinStreak) maxWinStreak = curWinStreak;
    } else if (net < 0) {
      curLossStreak++;
      curWinStreak = 0;
      if (curLossStreak > maxLossStreak) maxLossStreak = curLossStreak;
    }

    if (t.plannedRisk != null && t.plannedRisk > 0) {
      riskRecordedCount++;
    }
    if (t.emotionTag) {
      emotionCounts[t.emotionTag] = (emotionCounts[t.emotionTag] ?? 0) + 1;
    }
    for (const tag of parseJsonStringArray(t.tags)) {
      tagCounts[tag] = (tagCounts[tag] ?? 0) + 1;
    }
    for (const m of parseJsonStringArray(t.mistakes)) {
      mistakeCounts[m] = (mistakeCounts[m] ?? 0) + 1;
    }
    const cType = t.contractType ?? "UNSPECIFIED";
    if (!contractStats[cType]) {
      contractStats[cType] = { count: 0, netPnl: 0 };
    }
    contractStats[cType].count += 1;
    contractStats[cType].netPnl = Number(
      (contractStats[cType].netPnl + net).toFixed(2)
    );
    for (const fl of t.flags ?? []) {
      const key = `[${fl.severity}] ${fl.code}`;
      flagCounts[key] = (flagCounts[key] ?? 0) + 1;
    }
  }

  const riskCompliancePct =
    sorted.length > 0
      ? ((riskRecordedCount / sorted.length) * 100).toFixed(1)
      : "0.0";

  const timelineLines: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const t = sorted[i];
    const net = calculateNetPnl(t.grossPnl, t.fees);
    const rMult = calculateRMultiple(net, t.plannedRisk);
    const hold = formatHoldDuration(t.openedAt, t.closedAt);

    let gapInfo = "First trade of period";
    if (i > 0) {
      const prevEnd = new Date(getTradeEffectiveDate(sorted[i - 1])).getTime();
      const curStart = new Date(t.openedAt).getTime();
      if (!Number.isNaN(prevEnd) && !Number.isNaN(curStart)) {
        const gapMin = Math.round((curStart - prevEnd) / 60000);
        gapInfo =
          gapMin >= 0
            ? `+${gapMin}m after prev close`
            : `Overlapped prev trade (${gapMin}m)`;
      }
    }

    const flagsStr =
      (t.flags ?? []).length > 0
        ? (t.flags ?? []).map((f) => `${f.severity}:${f.code}`).join(", ")
        : "None";

    const aiGradeStr = t.aiReview
      ? `${t.aiReview.grade} (${t.aiReview.score}/100)`
      : "N/A";
    const tradeTags = parseJsonStringArray(t.tags);
    const tradeMistakes = parseJsonStringArray(t.mistakes);

    timelineLines.push(
      `#${i + 1} | ${t.symbol} ${t.side}${
        t.contractType ? ` (${t.contractType}${t.dte != null ? ` ${t.dte}DTE` : ""})` : ""
      } | Opened: ${t.openedAt} (${gapInfo}) | Hold: ${hold} | Net: $${net.toFixed(
        2
      )} | R: ${rMult != null ? `${rMult.toFixed(2)}R` : "N/A"} | Setup: ${
        t.setup?.name ?? "Unassigned"
      } | SelfGrade: ${t.selfSetupGrade ?? "Untagged"} | Emotion: ${
        t.emotionTag ?? "Untagged"
      } | Tags: ${
        tradeTags.length > 0 ? tradeTags.join(", ") : "None"
      } | Mistakes: ${
        tradeMistakes.length > 0 ? tradeMistakes.join(", ") : "None"
      } | Flags: ${flagsStr} | AI Grade: ${aiGradeStr} | Notes: ${
        t.notes || "None"
      }`
    );
  }

  const prompt = [
    `You are an elite trading performance psychologist and risk coach.`,
    `Analyze the trader's ${params.periodType} session (${params.periodStart} to ${params.periodEnd}) using ONLY the quantitative execution timeline, intervals, risk compliance, emotions, discipline flags, and notes below.`,
    ``,
    `PERIOD SUMMARY:`,
    `- Trades: ${metrics.tradeCount} (${metrics.winCount}W / ${metrics.lossCount}L / ${metrics.breakevenCount}BE)`,
    `- Net P&L: $${metrics.netPnl.toFixed(2)} | Win Rate: ${metrics.winRate.toFixed(1)}% | Profit Factor: ${
      metrics.profitFactor != null ? metrics.profitFactor.toFixed(2) : "N/A"
    } | Avg R: ${metrics.avgR != null ? `${metrics.avgR.toFixed(2)}R` : "N/A"}`,
    `- Max Win Streak: ${maxWinStreak} | Max Loss Streak: ${maxLossStreak}`,
    `- Planned Risk Compliance: ${riskCompliancePct}% (${riskRecordedCount}/${sorted.length} trades)`,
    `- Contract Type Breakdown: ${Object.entries(contractStats)
      .map(([k, v]) => `${k}×${v.count} ($${v.netPnl.toFixed(2)})`)
      .join(", ")}`,
    `- Emotion Tags: ${
      Object.keys(emotionCounts).length > 0
        ? Object.entries(emotionCounts)
            .map(([k, v]) => `${k}×${v}`)
            .join(", ")
        : "None recorded"
    }`,
    `- Setup & Context Tags: ${
      Object.keys(tagCounts).length > 0
        ? Object.entries(tagCounts)
            .map(([k, v]) => `${k}×${v}`)
            .join(", ")
        : "None recorded"
    }`,
    `- Declared Mistakes: ${
      Object.keys(mistakeCounts).length > 0
        ? Object.entries(mistakeCounts)
            .map(([k, v]) => `${k}×${v}`)
            .join(", ")
        : "None declared"
    }`,
    `- Discipline Flags Summary: ${
      Object.keys(flagCounts).length > 0
        ? Object.entries(flagCounts)
            .map(([k, v]) => `${k}×${v}`)
            .join(", ")
        : "None triggered"
    }`,
    ``,
    `CHRONOLOGICAL TRADE TIMELINE:`,
    ...timelineLines,
    ``,
    `COACHING INSTRUCTIONS:`,
    `- mindsetScore (0-100): Score emotional control, pacing, risk adherence, and discipline (do NOT just reward lucky P&L if discipline was poor).`,
    `- emotionalDiagnosis: Concise 2-3 sentence psychological diagnosis synthesizing how the trader handled wins, losses, intervals between trades, declared emotions, mistakes, and risk.`,
    `- behavioralLeaks: 2-4 concrete, data-backed behavioral leaks (explicitly cross-reference declared mistakes, setup tags, self-grades, CALL vs PUT directional bias if relevant, discipline flags, intervals, and emotion patterns).`,
    `- strengths: 2-4 concrete execution/psychological strengths observed in this period (including well-executed setup tags and positive emotional states).`,
    `- actionPlan: 2-4 specific, rules-based action items for the next session addressing the top mistakes and leaks.`,
  ].join("\n");

  const { model, data } = await generateStructuredJsonWithFallback({
    requestedModel: params.requestedModel,
    contents: [{ text: prompt }],
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        mindsetScore: { type: Type.INTEGER },
        emotionalDiagnosis: { type: Type.STRING },
        behavioralLeaks: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
        strengths: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
        actionPlan: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
      },
      required: [
        "mindsetScore",
        "emotionalDiagnosis",
        "behavioralLeaks",
        "strengths",
        "actionPlan",
      ],
    },
    zodSchema: coachReviewOutputSchema,
  });

  return {
    model,
    netPnlSnapshot: metrics.netPnl,
    review: data,
  };
}
