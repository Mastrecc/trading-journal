import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AiConfigError,
  AiInputError,
  suggestTradeTags,
} from "@/lib/ai/chart-analyzer";

const suggestTagsRequestSchema = z.object({
  symbol: z.string().optional(),
  side: z.string().optional(),
  grossPnl: z.number().nullable().optional(),
  fees: z.number().nullable().optional(),
  plannedRisk: z.number().nullable().optional(),
  setupName: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  filePath: z.string().nullable().optional(),
});

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const parsed = suggestTagsRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid tag suggestion request." },
        { status: 400 }
      );
    }

    const suggestions = await suggestTradeTags(parsed.data);
    return NextResponse.json({ suggestions });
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
    console.error("Suggest tags failed:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to suggest tags.",
      },
      { status: 500 }
    );
  }
}
