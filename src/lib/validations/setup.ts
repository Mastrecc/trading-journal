import { z } from "zod";

export const createSetupSchema = z.object({
  name: z.string().trim().min(1, "Setup name is required").max(80),
  description: z.string().trim().max(500).nullable().optional(),
  color: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/, "Color must be a valid hex code")
    .default("#38bdf8"),
  targetR: z.coerce
    .number()
    .finite()
    .positive("Target R must be > 0")
    .nullable()
    .optional(),
  sessionWindow: z.string().trim().max(60).nullable().optional(),
  rules: z
    .array(z.string().trim().min(1).max(240))
    .max(20)
    .default([]),
});

export const updateSetupSchema = createSetupSchema.partial();

export type CreateSetupInput = z.infer<typeof createSetupSchema>;
export type UpdateSetupInput = z.infer<typeof updateSetupSchema>;

export function parseSetupRules(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.map((item) => String(item).trim()).filter(Boolean);
    }
    return [];
  } catch {
    return raw
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  }
}
