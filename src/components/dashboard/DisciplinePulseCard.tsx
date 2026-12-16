"use client";

import * as React from "react";
import Link from "next/link";
import { AlertTriangle, ShieldAlert, ShieldCheck } from "lucide-react";
import type { DisciplinePulseSummary } from "@/lib/discipline";
import { formatPercent } from "@/lib/format";
import { isTauriRuntime, toTauriHref } from "@/lib/tauri-client";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

interface DisciplinePulseCardProps {
  pulse: DisciplinePulseSummary;
  selectedAccountId: string;
}

export function DisciplinePulseCard({
  pulse,
  selectedAccountId,
}: DisciplinePulseCardProps) {
  const flaggedHref =
    selectedAccountId !== "all"
      ? `/trades?accountId=${selectedAccountId}&flaggedOnly=1`
      : "/trades?flaggedOnly=1";

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          {pulse.alertCount > 0 ? (
            <ShieldAlert className="h-4 w-4 text-rose-400" />
          ) : (
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
          )}
          <CardTitle>Discipline Pulse</CardTitle>
        </div>
        {pulse.alertCount + pulse.warnCount > 0 && (
          <Link
            href={flaggedHref}
            onClick={(e) => {
              if (isTauriRuntime()) {
                e.preventDefault();
                window.location.assign(toTauriHref(flaggedHref));
              }
            }}
            className="text-xs font-medium text-sky-400 hover:text-sky-300"
          >
            Review flagged →
          </Link>
        )}
      </CardHeader>

      <CardContent className="flex flex-wrap items-center justify-between gap-4 py-3.5">
        <div className="flex items-center gap-6">
          <div>
            <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Clean Execution Rate
            </span>
            <span
              className={cn(
                "font-mono text-lg font-bold tabular-nums",
                pulse.cleanTradeRate >= 85
                  ? "text-emerald-400"
                  : pulse.cleanTradeRate >= 65
                  ? "text-amber-400"
                  : "text-rose-400"
              )}
            >
              {pulse.totalTrades > 0
                ? formatPercent(pulse.cleanTradeRate)
                : "—"}
            </span>
            <span className="ml-2 font-mono text-[11px] text-slate-500">
              ({pulse.cleanTradeCount}/{pulse.totalTrades} alert-free)
            </span>
          </div>

          <div className="flex items-center gap-2">
            <Badge variant={pulse.alertCount > 0 ? "loss" : "neutral"}>
              {pulse.alertCount} ALERT
            </Badge>
            <Badge
              className={
                pulse.warnCount > 0
                  ? "border-amber-500/30 bg-amber-500/15 text-amber-400"
                  : undefined
              }
              variant="neutral"
            >
              {pulse.warnCount} WARN
            </Badge>
            <Badge variant="accent">{pulse.infoCount} INFO</Badge>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {pulse.topCodes.length === 0 ? (
            <span className="text-xs text-slate-500">
              No discipline flags triggered.
            </span>
          ) : (
            pulse.topCodes.map((item) => (
              <span
                key={item.code}
                className="inline-flex items-center gap-1.5 rounded border border-[#1e2633] bg-[#090b0f] px-2 py-1 font-mono text-[11px] text-slate-300"
              >
                <AlertTriangle
                  className={cn(
                    "h-3 w-3",
                    item.severity === "ALERT"
                      ? "text-rose-400"
                      : item.severity === "WARN"
                      ? "text-amber-400"
                      : "text-sky-400"
                  )}
                />
                {item.code}
                <span className="text-slate-500">×{item.count}</span>
              </span>
            ))
          )}
        </div>
      </CardContent>
    </Card>
  );
}
