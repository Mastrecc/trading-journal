import * as React from "react";
import type { TradeAiReview } from "@/types/trading";
import { cn } from "@/lib/utils";

const GRADE_STYLES: Record<TradeAiReview["grade"], string> = {
  A: "border-emerald-500/40 bg-emerald-500/15 text-emerald-400",
  B: "border-sky-500/40 bg-sky-500/15 text-sky-400",
  C: "border-amber-500/40 bg-amber-500/15 text-amber-400",
  D: "border-orange-500/40 bg-orange-500/15 text-orange-400",
  F: "border-rose-500/40 bg-rose-500/15 text-rose-400",
};

export function AiGradeBadge({
  grade,
  score,
  size = "sm",
}: {
  grade: TradeAiReview["grade"];
  score?: number;
  size?: "sm" | "lg";
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center justify-center rounded border font-mono font-bold",
        GRADE_STYLES[grade],
        size === "lg"
          ? "h-10 min-w-10 px-2.5 text-lg"
          : "px-1.5 py-0.5 text-[11px]"
      )}
    >
      {grade}
      {score != null && size === "lg" && (
        <span className="ml-1.5 text-xs font-normal opacity-80">
          {score}/100
        </span>
      )}
    </span>
  );
}
