import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AiConfigError,
  AiInputError,
  extractChartMetadata,
} from "@/lib/ai/chart-analyzer";

const extractRequestSchema = z.object({
  filePath: z
    .string()
    .min(1)
    .refine((p) => p.startsWith("/uploads/"), {
      message: "filePath must start with /uploads/",
    }),
});

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const parsed = extractRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid filePath" },
        { status: 400 }
      );
    }

    const extracted = await extractChartMetadata(parsed.data.filePath);
    return NextResponse.json({ extracted });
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
    console.error("Chart metadata extraction failed:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to extract chart metadata.",
      },
      { status: 500 }
    );
  }
}
