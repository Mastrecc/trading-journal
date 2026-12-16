"use client";

import * as React from "react";
import type { DashboardMetrics } from "@/types/trading";
import { formatCurrency, formatPercent, formatRMultiple } from "@/lib/format";
import { cn } from "@/lib/utils";

interface KpiStripProps {
  metrics: DashboardMetrics;
}

export function KpiStrip({ metrics }: KpiStripProps) {
  const pfDisplay =
    metrics.profitFactor !== null
      ? metrics.profitFactor.toFixed(2)
      : metrics.winCount > 0 && metrics.lossCount === 0
      ? "∞"
      : "—";

  const cards = [
    {
      label: "Net P&L",
      value: formatCurrency(metrics.netPnl, { showSign: true }),
      valueClass:
        metrics.netPnl > 0
          ? "text-emerald-400"
          : metrics.netPnl < 0
          ? "text-rose-400"
          : "text-slate-100",
      sub: `Gross ${formatCurrency(metrics.grossPnl, { showSign: true })} · Fees ${formatCurrency(metrics.totalFees)}`,
    },
    {
      label: "Win Rate",
      value: metrics.tradeCount > 0 ? formatPercent(metrics.winRate) : "—",
      valueClass:
        metrics.winRate >= 50
          ? "text-emerald-400"
          : metrics.tradeCount > 0
          ? "text-amber-400"
          : "text-slate-400",
      sub: `${metrics.winCount}W · ${metrics.lossCount}L · ${metrics.breakevenCount}BE`,
    },
    {
      label: "Profit Factor",
      value: pfDisplay,
      valueClass:
        metrics.profitFactor !== null && metrics.profitFactor >= 1.5
          ? "text-emerald-400"
          : metrics.profitFactor !== null && metrics.profitFactor < 1
          ? "text-rose-400"
          : "text-slate-100",
      sub: `${metrics.tradeCount} total trades`,
    },
    {
      label: "Expectancy",
      value:
        metrics.tradeCount > 0
          ? formatCurrency(metrics.expectancy, { showSign: true })
          : "—",
      valueClass:
        metrics.expectancy > 0
          ? "text-emerald-400"
          : metrics.expectancy < 0
          ? "text-rose-400"
          : "text-slate-400",
      sub: "Avg Net P&L / trade",
    },
    {
      label: "Avg Win / Loss",
      value:
        metrics.tradeCount > 0
          ? `${formatCurrency(metrics.avgWin)} / ${formatCurrency(Math.abs(metrics.avgLoss))}`
          : "—",
      valueClass: "text-slate-100 text-base",
      sub: `Max DD: ${formatCurrency(metrics.maxDrawdown)}`,
    },
    {
      label: "Avg R-Multiple",
      value: formatRMultiple(metrics.avgR),
      valueClass:
        metrics.avgR != null && metrics.avgR > 0
          ? "text-emerald-400"
          : metrics.avgR != null && metrics.avgR < 0
          ? "text-rose-400"
          : "text-slate-400",
      sub: `Balance: ${formatCurrency(metrics.currentBalance)}`,
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      {cards.map((card) => (
        <div
          key={card.label}
          className="rounded-lg border border-[#1e2633] bg-[#0f131a] px-4 py-3"
        >
          <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            {card.label}
          </span>
          <span
            className={cn(
              "mt-1 block font-mono text-xl font-bold tabular-nums",
              card.valueClass
            )}
          >
            {card.value}
          </span>
          <span className="mt-1 block truncate font-mono text-[11px] text-slate-500">
            {card.sub}
          </span>
        </div>
      ))}
    </div>
  );
}
