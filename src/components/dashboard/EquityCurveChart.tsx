"use client";

import * as React from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { EquityCurvePoint } from "@/types/trading";
import { formatCurrency } from "@/lib/format";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

interface EquityCurveChartProps {
  data: EquityCurvePoint[];
  initialBalance: number;
}

export function EquityCurveChart({
  data,
  initialBalance,
}: EquityCurveChartProps) {
  const [mode, setMode] = React.useState<"cumulative" | "equity">("cumulative");

  const isPositive =
    data.length === 0 || data[data.length - 1].cumulativePnl >= 0;
  const strokeColor = isPositive ? "#10b981" : "#f43f5e";

  return (
    <Card className="flex flex-col">
      <CardHeader>
        <CardTitle>Equity Curve</CardTitle>
        <div className="flex items-center gap-1 rounded-md border border-[#1e2633] bg-[#090b0f] p-0.5">
          <button
            type="button"
            onClick={() => setMode("cumulative")}
            className={cn(
              "rounded px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
              mode === "cumulative"
                ? "bg-[#151b24] text-sky-400"
                : "text-slate-400 hover:text-slate-200"
            )}
          >
            Cumulative P&L
          </button>
          <button
            type="button"
            onClick={() => setMode("equity")}
            className={cn(
              "rounded px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
              mode === "equity"
                ? "bg-[#151b24] text-sky-400"
                : "text-slate-400 hover:text-slate-200"
            )}
          >
            Account Equity
          </button>
        </div>
      </CardHeader>
      <CardContent className="h-[290px] w-full pt-4">
        {data.length === 0 ? (
          <div className="flex h-full items-center justify-center text-xs text-slate-500">
            Log trades to render your equity curve.
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart
              data={data}
              margin={{ top: 6, right: 10, left: 0, bottom: 0 }}
            >
              <defs>
                <linearGradient id="equityGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop
                    offset="5%"
                    stopColor={strokeColor}
                    stopOpacity={0.28}
                  />
                  <stop offset="95%" stopColor={strokeColor} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid
                stroke="#1e2633"
                strokeDasharray="3 3"
                vertical={false}
              />
              <XAxis
                dataKey="label"
                stroke="#64748b"
                fontSize={11}
                tickLine={false}
                axisLine={false}
              />
              <YAxis
                stroke="#64748b"
                fontSize={11}
                tickLine={false}
                axisLine={false}
                width={68}
                tickFormatter={(v: number) =>
                  `$${Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(1)}k` : v}`
                }
              />
              <ReferenceLine
                y={mode === "cumulative" ? 0 : initialBalance}
                stroke="#334155"
                strokeDasharray="4 4"
              />
              <Tooltip
                content={({ active, payload }) => {
                  if (!active || !payload?.length) return null;
                  const pt = payload[0].payload as EquityCurvePoint;
                  return (
                    <div className="rounded-lg border border-[#243042] bg-[#090b0f] px-3 py-2 text-xs shadow-xl">
                      <div className="mb-1 flex items-center justify-between gap-4 font-mono">
                        <span className="font-semibold text-slate-100">
                          #{pt.index} · {pt.symbol}
                        </span>
                        <span className="text-slate-400">
                          {pt.date.slice(0, 10)}
                        </span>
                      </div>
                      <div className="space-y-0.5 font-mono">
                        <div className="flex justify-between gap-4">
                          <span className="text-slate-400">Trade Net:</span>
                          <span
                            className={
                              pt.netPnl >= 0
                                ? "text-emerald-400"
                                : "text-rose-400"
                            }
                          >
                            {formatCurrency(pt.netPnl, { showSign: true })}
                          </span>
                        </div>
                        <div className="flex justify-between gap-4">
                          <span className="text-slate-400">Cum. P&L:</span>
                          <span className="text-slate-100">
                            {formatCurrency(pt.cumulativePnl, {
                              showSign: true,
                            })}
                          </span>
                        </div>
                        <div className="flex justify-between gap-4">
                          <span className="text-slate-400">Equity:</span>
                          <span className="text-sky-400">
                            {formatCurrency(pt.equity)}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                }}
              />
              <Area
                type="monotone"
                dataKey={mode === "cumulative" ? "cumulativePnl" : "equity"}
                stroke={strokeColor}
                strokeWidth={2}
                fill="url(#equityGrad)"
                dot={{ r: 2.5, fill: strokeColor, strokeWidth: 0 }}
                activeDot={{ r: 4, fill: strokeColor }}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </CardContent>
    </Card>
  );
}
