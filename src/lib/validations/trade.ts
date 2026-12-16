import { z } from "zod";

export const EMOTION_TAGS = [
  "CALM",
  "FOCUSED",
  "NERVOUS",
  "RUSHED",
  "FOMO",
  "REVENGE",
  "HESITANT",
  "IMPATIENT",
  "OVERCONFIDENT",
] as const;

export const SELF_SETUP_GRADES = [
  "EXCELLENT",
  "GOOD",
  "AVERAGE",
  "POOR",
  "BAD",
] as const;

export const CONTRACT_TYPES = ["CALL", "PUT", "STOCK"] as const;

export const QUICK_SETUP_TAGS = [
  "Breakout",
  "Pullback",
  "Reversal",
  "Trend",
  "Gap",
  "Range",
  "Support",
  "Resistance",
] as const;

export const QUICK_MISTAKE_TAGS = [
  "FOMO",
  "Revenge",
  "Oversized",
  "Early exit",
  "No stop",
  "Chased",
  "Hesitated",
] as const;

export function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.map((v) => String(v).trim()).filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

export const snapshotInputSchema = z.object({
  filePath: z
    .string()
    .min(1)
    .refine((p) => p.startsWith("/uploads/"), {
      message: "Snapshot path must start with /uploads/",
    }),
  stage: z.enum(["CONTEXT", "ENTRY", "EXIT"]).default("ENTRY"),
  timeframe: z.string().trim().min(1).max(20).default("5m"),
});

export const createTradeSchema = z.object({
  accountId: z.string().trim().min(1, "Account is required"),
  setupId: z.string().trim().nullable().optional(),
  symbol: z
    .string()
    .trim()
    .min(1, "Symbol is required")
    .max(24)
    .transform((s) => s.toUpperCase()),
  side: z.enum(["LONG", "SHORT"]),
  contractType: z.enum(CONTRACT_TYPES).nullable().optional(),
  dte: z.coerce.number().int().min(0).max(3650).nullable().optional(),
  openedAt: z.string().trim().min(1, "Open date/time is required"),
  closedAt: z.string().trim().nullable().optional(),
  grossPnl: z.coerce.number().finite("Gross P&L must be a valid number"),
  fees: z.coerce
    .number()
    .finite()
    .min(0, "Fees cannot be negative")
    .default(0),
  entryPrice: z.coerce.number().finite().min(0).nullable().optional(),
  exitPrice: z.coerce.number().finite().min(0).nullable().optional(),
  quantity: z.coerce.number().finite().positive().nullable().optional(),
  plannedRisk: z.coerce
    .number()
    .finite()
    .positive("Planned risk must be > 0")
    .nullable()
    .optional(),
  notes: z.string().max(10000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
  mistakes: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  selfSetupGrade: z.enum(SELF_SETUP_GRADES).nullable().optional(),
  emotionTag: z.enum(EMOTION_TAGS).nullable().optional(),
  snapshots: z.array(snapshotInputSchema).default([]),
});

export const updateTradeSchema = createTradeSchema.partial();

export type CreateTradeInput = z.infer<typeof createTradeSchema>;
export type UpdateTradeInput = z.infer<typeof updateTradeSchema>;
export type SnapshotInput = z.infer<typeof snapshotInputSchema>;
