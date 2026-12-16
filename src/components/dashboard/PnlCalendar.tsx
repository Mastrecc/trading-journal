"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { DailyPnlSummary } from "@/types/trading";
import { formatCurrency } from "@/lib/format";
import { navigateApp } from "@/lib/tauri-client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

interface PnlCalendarProps {
  dailyMap: Record<string, DailyPnlSummary>;
  expanded?: boolean;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function PnlCalendar({ dailyMap, expanded = false }: PnlCalendarProps) {
  const router = useRouter();
  const [cursor, setCursor] = React.useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const firstDayOfWeek = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const monthPrefix = `${year}-${String(month + 1).padStart(2, "0")}`;
  const monthLabel = new Intl.DateTimeFormat("en-US", {
    month: "long",
    year: "numeric",
  }).format(cursor);

  let monthPnl = 0;
  let monthTrades = 0;
  for (const [dateKey, summary] of Object.entries(dailyMap)) {
    if (dateKey.startsWith(monthPrefix)) {
      monthPnl += summary.netPnl;
      monthTrades += summary.tradeCount;
    }
  }

  const cells: (number | null)[] = [];
  for (let i = 0; i < firstDayOfWeek; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);

  const weeks: (number | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) {
    weeks.push(cells.slice(i, i + 7));
  }

  return (
    <Card className="flex flex-col">
      <CardHeader>
        <div className="flex items-center gap-3">
          <CardTitle>P&L Calendar</CardTitle>
          <span
            className={cn(
              "rounded px-2 py-0.5 font-mono text-xs font-semibold",
              monthPnl > 0
                ? "bg-emerald-500/15 text-emerald-400"
                : monthPnl < 0
                ? "bg-rose-500/15 text-rose-400"
                : "bg-[#151b24] text-slate-400"
            )}
          >
            {formatCurrency(monthPnl, { showSign: true })} ({monthTrades})
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setCursor(new Date(year, month - 1, 1))}
            className="rounded p-1 text-slate-400 hover:bg-[#151b24] hover:text-slate-100 cursor-pointer"
            aria-label="Previous month"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="min-w-[116px] text-center text-xs font-medium text-slate-200">
            {monthLabel}
          </span>
          <button
            type="button"
            onClick={() => setCursor(new Date(year, month + 1, 1))}
            className="rounded p-1 text-slate-400 hover:bg-[#151b24] hover:text-slate-100 cursor-pointer"
            aria-label="Next month"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </CardHeader>

      <CardContent className="p-3">
        <div className="grid grid-cols-8 gap-1.5 text-center">
          {WEEKDAYS.map((day) => (
            <div
              key={day}
              className="py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500"
            >
              {day}
            </div>
          ))}
          <div className="py-1 text-[10px] font-semibold uppercase tracking-wider text-sky-400/80">
            Week
          </div>

          {weeks.map((week, weekIdx) => {
            let weekPnl = 0;
            let weekTrades = 0;
            const validDates: string[] = [];

            for (const day of week) {
              if (day === null) continue;
              const dateKey = `${monthPrefix}-${String(day).padStart(2, "0")}`;
              validDates.push(dateKey);
              const summary = dailyMap[dateKey];
              if (summary) {
                weekPnl = Number((weekPnl + summary.netPnl).toFixed(2));
                weekTrades += summary.tradeCount;
              }
            }

            const weekHasTrades = weekTrades > 0;
            const weekWin = weekHasTrades && weekPnl > 0;
            const weekLoss = weekHasTrades && weekPnl < 0;
            const weekStart = validDates[0];
            const weekEnd = validDates[validDates.length - 1];

            return (
              <React.Fragment key={`week-${weekIdx}`}>
                {week.map((day, dayIdx) => {
                  if (day === null) {
                    return (
                      <div
                        key={`empty-${weekIdx}-${dayIdx}`}
                        className={cn(
                          "rounded-md bg-[#090b0f]/40",
                          expanded ? "h-24" : "h-14"
                        )}
                      />
                    );
                  }

                  const dateKey = `${monthPrefix}-${String(day).padStart(2, "0")}`;
                  const summary = dailyMap[dateKey];
                  const hasTrades = Boolean(summary && summary.tradeCount > 0);
                  const isWin = summary && summary.netPnl > 0;
                  const isLoss = summary && summary.netPnl < 0;

                  return (
                    <button
                      key={dateKey}
                      type="button"
                      disabled={!hasTrades}
                      onClick={() => {
                        if (hasTrades) {
                          navigateApp(router, `/trades?from=${dateKey}&to=${dateKey}`);
                        }
                      }}
                      className={cn(
                        "flex flex-col justify-between rounded-md border p-1.5 text-left transition-colors",
                        expanded ? "h-24" : "h-14",
                        hasTrades ? "cursor-pointer" : "cursor-default",
                        isWin
                          ? "border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20"
                          : isLoss
                          ? "border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20"
                          : hasTrades
                          ? "border-slate-700 bg-slate-800/40 hover:bg-slate-800/70"
                          : "border-[#1a202c] bg-[#090b0f]/70"
                      )}
                    >
                      <span className="font-mono text-[10px] text-slate-400">
                        {day}
                      </span>

                      {hasTrades && summary ? (
                        <div className="flex flex-col">
                          <span
                            className={cn(
                              "truncate font-mono font-semibold tabular-nums",
                              expanded ? "text-xs" : "text-[11px]",
                              isWin
                                ? "text-emerald-400"
                                : isLoss
                                ? "text-rose-400"
                                : "text-slate-300"
                            )}
                          >
                            {summary.netPnl >= 0 ? "+" : "-"}$
                            {Math.abs(summary.netPnl).toFixed(0)}
                          </span>
                          {expanded && (
                            <span className="font-mono text-[10px] text-slate-400">
                              {summary.tradeCount}{" "}
                              {summary.tradeCount === 1 ? "trade" : "trades"}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span />
                      )}
                    </button>
                  );
                })}

                {/* Weekly P&L Summary Cell */}
                <button
                  type="button"
                  disabled={!weekHasTrades}
                  onClick={() => {
                    if (weekHasTrades && weekStart && weekEnd) {
                      navigateApp(router, `/trades?from=${weekStart}&to=${weekEnd}`);
                    }
                  }}
                  className={cn(
                    "flex flex-col justify-between rounded-md border p-1.5 text-left transition-colors",
                    expanded ? "h-24" : "h-14",
                    weekHasTrades ? "cursor-pointer" : "cursor-default",
                    weekWin
                      ? "border-emerald-500/35 bg-emerald-500/12 hover:bg-emerald-500/20"
                      : weekLoss
                      ? "border-rose-500/35 bg-rose-500/12 hover:bg-rose-500/20"
                      : weekHasTrades
                      ? "border-slate-700 bg-slate-800/40 hover:bg-slate-800/70"
                      : "border-[#1a202c] bg-[#0b0e14]"
                  )}
                >
                  <span className="font-mono text-[10px] font-semibold text-slate-500">
                    {expanded ? `WEEK ${weekIdx + 1}` : `W${weekIdx + 1}`}
                  </span>
                  {weekHasTrades ? (
                    <div className="flex flex-col">
                      <span
                        className={cn(
                          "truncate font-mono font-bold tabular-nums",
                          expanded ? "text-xs" : "text-[11px]",
                          weekWin
                            ? "text-emerald-400"
                            : weekLoss
                            ? "text-rose-400"
                            : "text-slate-300"
                        )}
                      >
                        {weekPnl >= 0 ? "+" : "-"}$
                        {Math.abs(weekPnl).toFixed(0)}
                      </span>
                      <span className="font-mono text-[10px] text-slate-400">
                        {expanded
                          ? `${weekTrades} ${
                              weekTrades === 1 ? "trade" : "trades"
                            }`
                          : `${weekTrades}t`}
                      </span>
                    </div>
                  ) : (
                    <span className="font-mono text-[10px] text-slate-600">
                      —
                    </span>
                  )}
                </button>
              </React.Fragment>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
