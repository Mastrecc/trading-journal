import * as React from "react";
import { cn } from "@/lib/utils";

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: "default" | "profit" | "loss" | "neutral" | "accent";
}

export function Badge({
  className,
  variant = "default",
  ...props
}: BadgeProps) {
  const variants: Record<NonNullable<BadgeProps["variant"]>, string> = {
    default: "bg-[#151b24] text-slate-300 border-[#243042]",
    profit: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
    loss: "bg-rose-500/15 text-rose-400 border-rose-500/30",
    neutral: "bg-slate-800/70 text-slate-300 border-slate-700",
    accent: "bg-sky-500/15 text-sky-400 border-sky-500/30",
  };

  return (
    <span
      className={cn(
        "inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[11px] font-medium",
        variants[variant],
        className
      )}
      {...props}
    />
  );
}
