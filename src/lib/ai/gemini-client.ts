import { GoogleGenAI, type ContentListUnion, type Schema } from "@google/genai";
import type { z } from "zod";

export const FALLBACK_GEMINI_MODELS = [
  "gemini-3.7-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash",
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini-2.5-flash-lite",
] as const;

export const DEFAULT_GEMINI_MODEL =
  process.env.GEMINI_MODEL?.trim() || FALLBACK_GEMINI_MODELS[0];

export class AiConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiConfigError";
  }
}

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new AiConfigError("GEMINI_API_KEY is not configured in .env.local");
  }
  return new GoogleGenAI({ apiKey });
}

function isRetryableModelError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = (err as { status?: number }).status;
  if (status === 404 || status === 429 || status === 500 || status === 503) {
    return true;
  }
  const msg =
    err instanceof Error ? err.message : JSON.stringify(err);
  return (
    msg.includes("503") ||
    msg.includes("429") ||
    msg.includes("404") ||
    msg.includes("UNAVAILABLE") ||
    msg.includes("NOT_FOUND") ||
    msg.includes("RESOURCE_EXHAUSTED") ||
    msg.includes("high demand")
  );
}

export async function generateStructuredJsonWithFallback<T>(params: {
  requestedModel?: string;
  contents: ContentListUnion;
  responseSchema: Schema;
  zodSchema: z.ZodType<T>;
}): Promise<{ model: string; data: T }> {
  const ai = getGeminiClient();

  const candidates = Array.from(
    new Set(
      [
        params.requestedModel?.trim(),
        process.env.GEMINI_MODEL?.trim(),
        ...FALLBACK_GEMINI_MODELS,
      ].filter((m): m is string => Boolean(m))
    )
  );

  let lastError: unknown = null;

  for (const model of candidates) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: params.contents,
        config: {
          responseMimeType: "application/json",
          responseSchema: params.responseSchema,
        },
      });

      const rawText = response.text?.trim();
      if (!rawText) {
        throw new Error(`Model ${model} returned an empty response.`);
      }

      const data = params.zodSchema.parse(JSON.parse(rawText));
      return { model, data };
    } catch (err) {
      lastError = err;
      if (isRetryableModelError(err)) {
        continue;
      }
      throw err;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("All Gemini models are currently unavailable.");
}
