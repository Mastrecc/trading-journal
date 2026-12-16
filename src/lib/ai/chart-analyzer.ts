import fs from "node:fs/promises";
import path from "node:path";
import { Type } from "@google/genai";
import { z } from "zod";
import type { TradeWithRelations } from "@/types/trading";
import {
  AiConfigError,
  DEFAULT_GEMINI_MODEL,
  generateStructuredJsonWithFallback,
} from "@/lib/ai/gemini-client";
import { calculateNetPnl, calculateRMultiple } from "@/lib/metrics";
import { parseSetupRules } from "@/lib/validations/setup";
import {
  EMOTION_TAGS,
  QUICK_MISTAKE_TAGS,
  QUICK_SETUP_TAGS,
  SELF_SETUP_GRADES,
  parseJsonStringArray,
} from "@/lib/validations/trade";

export { AiConfigError, DEFAULT_GEMINI_MODEL };

const UPLOADS_ROOT = path.join(process.cwd(), "public", "uploads");

export class AiInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiInputError";
  }
}

const aiReviewOutputSchema = z.object({
  grade: z.enum(["A", "B", "C", "D", "F"]),
  score: z.number().int().min(0).max(100),
  structureRead: z.string().min(1),
  entryQuality: z.string().min(1),
  playbookAlignment: z.string().min(1),
  beforeAfterNarrative: z.string().min(1),
  actionableTakeaway: z.string().min(1),
});

export type AiReviewOutput = z.infer<typeof aiReviewOutputSchema>;

const chartExtractOutputSchema = z.object({
  symbol: z.string().nullable(),
  side: z.enum(["LONG", "SHORT"]).nullable(),
  timeframe: z.string().nullable(),
  notesHint: z.string().nullable(),
});

export type ChartExtractOutput = z.infer<typeof chartExtractOutputSchema>;

function getMimeTypeFromPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return "image/png";
}

async function readLocalUploadBase64(publicPath: string): Promise<{
  data: string;
  mimeType: string;
}> {
  if (!publicPath.startsWith("/uploads/")) {
    throw new AiInputError("Snapshot path must start with /uploads/");
  }
  const relative = publicPath.replace(/^\/uploads\//, "");
  const resolved = path.resolve(UPLOADS_ROOT, relative);
  if (!resolved.startsWith(UPLOADS_ROOT)) {
    throw new AiInputError("Invalid snapshot path.");
  }

  try {
    const buf = await fs.readFile(resolved);
    return {
      data: buf.toString("base64"),
      mimeType: getMimeTypeFromPath(resolved),
    };
  } catch {
    throw new AiInputError(`Snapshot image file not found: ${publicPath}`);
  }
}

function formatHoldDuration(openedAt: string, closedAt: string | null): string {
  if (!closedAt) return "Open / Unknown";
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

export async function analyzeTradeCharts(
  trade: TradeWithRelations,
  requestedModel?: string
): Promise<{ model: string; review: AiReviewOutput }> {
  const hasSnapshots = Boolean(trade.snapshots && trade.snapshots.length > 0);
  const netPnl = calculateNetPnl(trade.grossPnl, trade.fees);
  const rMult = calculateRMultiple(netPnl, trade.plannedRisk);
  const setupRules = parseSetupRules(trade.setup?.rules);
  const holdTime = formatHoldDuration(trade.openedAt, trade.closedAt);
  const emotionTag = trade.emotionTag ?? "Not recorded";
  const tradeTags = parseJsonStringArray(trade.tags);
  const tradeMistakes = parseJsonStringArray(trade.mistakes);
  const selfSetupGrade = trade.selfSetupGrade ?? "Not graded";

  const contextLines = [
    `You are an institutional trading performance coach auditing a completed trade.`,
    hasSnapshots
      ? `Evaluate the chart snapshots objectively against the trader's execution metrics, playbook rules, and discipline flags.`
      : `NO chart screenshots were attached to this trade (e.g., broker CSV import or quantitative log). Perform a rigorous quantitative & behavioral audit using ONLY the execution fills, hold time, risk/R metrics, playbook rules, emotion tag, notes, and discipline flags provided below. Do NOT invent or assume any visual chart patterns, indicators, or candle formations.`,
    ``,
    `TRADE METRICS:`,
    `- Symbol: ${trade.symbol}`,
    `- Side: ${trade.side}`,
    `- Contract Type: ${trade.contractType ?? "Unspecified"}${
      trade.dte != null ? ` (${trade.dte}DTE)` : ""
    }`,
    `- Opened: ${trade.openedAt}`,
    `- Closed: ${trade.closedAt ?? "N/A"}`,
    `- Hold Time: ${holdTime}`,
    `- Gross P&L: $${trade.grossPnl.toFixed(2)} | Fees: $${trade.fees.toFixed(2)} | Net P&L: $${netPnl.toFixed(2)}`,
    `- Planned Risk (1R): ${trade.plannedRisk != null ? `$${trade.plannedRisk.toFixed(2)}` : "Not recorded"}`,
    `- Actual R-Multiple: ${rMult != null ? `${rMult.toFixed(2)}R` : "N/A"}`,
    `- Self Setup Grade: ${selfSetupGrade}`,
    `- Emotion Tag: ${emotionTag}`,
    `- Setup Tags: ${tradeTags.length > 0 ? tradeTags.join(", ") : "None"}`,
    `- Declared Mistakes: ${tradeMistakes.length > 0 ? tradeMistakes.join(", ") : "None"}`,
    `- Trader Notes: ${trade.notes || "None"}`,
  ];

  if (trade.setup) {
    contextLines.push(
      ``,
      `ASSIGNED PLAYBOOK SETUP: ${trade.setup.name}`,
      `- Target R: ${trade.setup.targetR != null ? `${trade.setup.targetR}R` : "N/A"}`,
      `- Session Window: ${trade.setup.sessionWindow ?? "N/A"}`,
      `- Checklist Rules: ${
        setupRules.length > 0 ? setupRules.join(" | ") : "None specified"
      }`
    );
  } else {
    contextLines.push(``, `ASSIGNED PLAYBOOK SETUP: None (Unassigned)`);
  }

  if (trade.flags && trade.flags.length > 0) {
    contextLines.push(
      ``,
      `DISCIPLINE FLAGS TRIGGERED:`,
      ...trade.flags.map((f) => `- [${f.severity}] ${f.code}: ${f.message}`)
    );
  } else {
    contextLines.push(``, `DISCIPLINE FLAGS TRIGGERED: None`);
  }

  if (trade.fills && trade.fills.length > 0) {
    const entrySide = trade.side === "LONG" ? "BUY" : "SELL";
    const entryFills = trade.fills.filter((f) => f.side === entrySide);
    const exitFills = trade.fills.filter((f) => f.side !== entrySide);
    const scalingNote =
      entryFills.length > 1 || exitFills.length > 1
        ? ` (${entryFills.length} entry fills, ${exitFills.length} exit fills — evaluate scaling/averaging behavior)`
        : "";

    contextLines.push(
      ``,
      `EXECUTION FILLS${scalingNote}:`,
      ...trade.fills.map(
        (f) =>
          `- ${f.executedAt}: ${f.side} ${f.quantity} @ $${f.price} (comm $${f.commission.toFixed(2)})`
      )
    );
  }

  contextLines.push(
    ``,
    `GRADING RUBRIC:`,
    `- Grade A (90-100): Clean execution, strong risk/R management, aligned with playbook rules, no risk/discipline breaches.`,
    `- Grade B (75-89): Solid setup and execution with minor timing or management flaws.`,
    `- Grade C (60-74): Mediocre execution, chasing, missing planned risk, or partial rule drift.`,
    `- Grade D (40-59): Poor position management, late entry, or discipline warning.`,
    `- Grade F (0-39): Severe discipline breach (risk breach, revenge trade, oversizing) or random entry.`,
    hasSnapshots
      ? `Keep each field concise, specific to the charts, and directly actionable.`
      : `Since no images were provided: use 'structureRead' to evaluate position management & execution sequencing (scaling in/out, averaging behavior, hold time, and session window alignment), and use 'entryQuality' to evaluate sizing, fill execution efficiency, and risk-reward discipline. Keep every field concise and strictly grounded in the provided data.`
  );

  const parts: Array<
    { text: string } | { inlineData: { data: string; mimeType: string } }
  > = [{ text: contextLines.join("\n") }];

  if (hasSnapshots) {
    for (let i = 0; i < trade.snapshots.length; i++) {
      const snap = trade.snapshots[i];
      const img = await readLocalUploadBase64(snap.filePath);
      parts.push({
        text: `[Snapshot #${i + 1} — Stage: ${snap.stage}, Timeframe: ${snap.timeframe}]`,
      });
      parts.push({
        inlineData: {
          data: img.data,
          mimeType: img.mimeType,
        },
      });
    }
  }

  const { model, data } = await generateStructuredJsonWithFallback({
    requestedModel,
    contents: parts,
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        grade: {
          type: Type.STRING,
          enum: ["A", "B", "C", "D", "F"],
        },
        score: {
          type: Type.INTEGER,
        },
        structureRead: { type: Type.STRING },
        entryQuality: { type: Type.STRING },
        playbookAlignment: { type: Type.STRING },
        beforeAfterNarrative: { type: Type.STRING },
        actionableTakeaway: { type: Type.STRING },
      },
      required: [
        "grade",
        "score",
        "structureRead",
        "entryQuality",
        "playbookAlignment",
        "beforeAfterNarrative",
        "actionableTakeaway",
      ],
    },
    zodSchema: aiReviewOutputSchema,
  });

  return { model, review: data };
}

export async function extractChartMetadata(
  filePath: string
): Promise<ChartExtractOutput> {
  const img = await readLocalUploadBase64(filePath);

  const { data } = await generateStructuredJsonWithFallback({
    contents: [
      {
        text: [
          "Inspect this trading chart screenshot and extract visible metadata if clearly readable:",
          "- symbol: ticker symbol (uppercase, e.g. SPY, NVDA, QQQ, ES) or null if unclear.",
          "- side: 'LONG' or 'SHORT' based on visible position/order markers or setup direction, or null if unclear.",
          "- timeframe: chart timeframe (e.g. '1m', '5m', '15m', '1H', 'D') or null.",
          "- notesHint: 1 concise sentence summarizing the key price action/levels visible on the chart.",
        ].join("\n"),
      },
      {
        inlineData: {
          data: img.data,
          mimeType: img.mimeType,
        },
      },
    ],
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        symbol: { type: Type.STRING, nullable: true },
        side: { type: Type.STRING, enum: ["LONG", "SHORT"], nullable: true },
        timeframe: { type: Type.STRING, nullable: true },
        notesHint: { type: Type.STRING, nullable: true },
      },
      required: ["symbol", "side", "timeframe", "notesHint"],
    },
    zodSchema: chartExtractOutputSchema,
  });

  return data;
}

const tagSuggestOutputSchema = z.object({
  tags: z.array(z.string().min(1)).max(6),
  mistakes: z.array(z.string().min(1)).max(4),
  emotionTag: z.enum(EMOTION_TAGS).nullable(),
  selfSetupGrade: z.enum(SELF_SETUP_GRADES).nullable(),
});

export type TagSuggestOutput = z.infer<typeof tagSuggestOutputSchema>;

export async function suggestTradeTags(params: {
  symbol?: string;
  side?: string;
  grossPnl?: number | null;
  fees?: number | null;
  plannedRisk?: number | null;
  setupName?: string | null;
  notes?: string | null;
  filePath?: string | null;
}): Promise<TagSuggestOutput> {
  const prompt = [
    `Suggest concise trading journal tags for this trade using the available metadata${
      params.filePath ? " and the attached chart screenshot" : ""
    }.`,
    `Prefer standard labels when applicable:`,
    `- Setup tags pool: ${QUICK_SETUP_TAGS.join(", ")}`,
    `- Mistake tags pool: ${QUICK_MISTAKE_TAGS.join(", ")}`,
    ``,
    `TRADE CONTEXT:`,
    `- Symbol: ${params.symbol || "Unknown"}`,
    `- Side: ${params.side || "Unknown"}`,
    `- Gross P&L: ${params.grossPnl != null ? `$${params.grossPnl}` : "N/A"}`,
    `- Planned Risk: ${params.plannedRisk != null ? `$${params.plannedRisk}` : "N/A"}`,
    `- Playbook Setup: ${params.setupName || "None"}`,
    `- Notes: ${params.notes || "None"}`,
    ``,
    `Return up to 4 relevant setup/context tags, up to 3 mistakes (only if evidence of an error exists, otherwise empty array), plus optional emotionTag and selfSetupGrade if clearly supported.`,
  ].join("\n");

  const contents: Array<
    { text: string } | { inlineData: { data: string; mimeType: string } }
  > = [{ text: prompt }];

  if (params.filePath && params.filePath.startsWith("/uploads/")) {
    const img = await readLocalUploadBase64(params.filePath);
    contents.push({
      inlineData: { data: img.data, mimeType: img.mimeType },
    });
  }

  const { data } = await generateStructuredJsonWithFallback({
    contents,
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        tags: { type: Type.ARRAY, items: { type: Type.STRING } },
        mistakes: { type: Type.ARRAY, items: { type: Type.STRING } },
        emotionTag: {
          type: Type.STRING,
          enum: [...EMOTION_TAGS],
          nullable: true,
        },
        selfSetupGrade: {
          type: Type.STRING,
          enum: [...SELF_SETUP_GRADES],
          nullable: true,
        },
      },
      required: ["tags", "mistakes", "emotionTag", "selfSetupGrade"],
    },
    zodSchema: tagSuggestOutputSchema,
  });

  return data;
}
