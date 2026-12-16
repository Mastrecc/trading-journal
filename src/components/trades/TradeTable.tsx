"use client";

import * as React from "react";
import Link from "next/link";
import {
  Camera,
  ExternalLink,
  Pencil,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type { TradeWithRelations } from "@/types/trading";
import { calculateNetPnl, calculateRMultiple } from "@/lib/metrics";
import { formatCurrency, formatDateTime, formatRMultiple } from "@/lib/format";
import { isTauriRuntime, toTauriHref } from "@/lib/tauri-client";
import { parseJsonStringArray } from "@/lib/validations/trade";
import { Badge } from "@/components/ui/badge";
import { AiGradeBadge } from "@/components/trades/AiGradeBadge";
import { cn } from "@/lib/utils";

interface TradeTableProps {
  trades: TradeWithRelations[];
  onEdit?: (trade: TradeWithRelations) => void;
  onDelete?: (trade: TradeWithRelations) => void;
  compact?: boolean;
}

export function TradeTable({
  trades,
  onEdit,
  onDelete,
  compact = false,
}: TradeTableProps) {
  if (trades.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-[#1e2633] bg-[#0f131a]/50 py-12 text-center">
        <p className="text-sm font-medium text-slate-300">No trades logged yet</p>
        <p className="mt-1 text-xs text-slate-500">
          Click &ldquo;Log Trade&rdquo; and paste a chart screenshot with Ctrl+V.
        </p>
      </div>
    );
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-[#1e2633] bg-[#0f131a]">
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          <tr className="border-b border-[#1e2633] bg-[#0b0e14] text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            <th className="px-3.5 py-2.5">Date</th>
            <th className="px-3.5 py-2.5">Symbol</th>
            <th className="px-3.5 py-2.5">Side</th>
            {!compact && <th className="px-3.5 py-2.5">Entry → Exit</th>}
            {!compact && <th className="px-3.5 py-2.5">Setup</th>}
            {!compact && <th className="px-3.5 py-2.5">Tags / Mistakes</th>}
            <th className="px-3.5 py-2.5 text-center">Flags</th>
            {!compact && <th className="px-3.5 py-2.5 text-center">AI</th>}
            <th className="px-3.5 py-2.5 text-center">Charts</th>
            {!compact && <th className="px-3.5 py-2.5 text-right">Gross</th>}
            {!compact && <th className="px-3.5 py-2.5 text-right">Fees</th>}
            <th className="px-3.5 py-2.5 text-right">Net P&L</th>
            <th className="px-3.5 py-2.5 text-right">R</th>
            <th className="px-3.5 py-2.5 text-right">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#1e2633]/70">
          {trades.map((trade) => {
            const netPnl = calculateNetPnl(trade.grossPnl, trade.fees);
            const rMult = calculateRMultiple(netPnl, trade.plannedRisk);
            const isWin = netPnl > 0;
            const isLoss = netPnl < 0;
            const detailHref = isTauriRuntime()
              ? `/trades/detail?id=${trade.id}`
              : `/trades/${trade.id}`;
            const flags = trade.flags ?? [];
            const tradeTags = parseJsonStringArray(trade.tags);
            const tradeMistakes = parseJsonStringArray(trade.mistakes);
            const alertCount = flags.filter((f) => f.severity === "ALERT").length;
            const warnCount = flags.filter((f) => f.severity === "WARN").length;
            const flagTooltip =
              flags.length > 0
                ? flags.map((f) => `[${f.severity}] ${f.code}: ${f.message}`).join("\n")
                : "No discipline flags";

            return (
              <tr
                key={trade.id}
                className="transition-colors hover:bg-[#151b24]/70"
              >
                <td className="whitespace-nowrap px-3.5 py-2.5 font-mono text-xs text-slate-400">
                  {formatDateTime(trade.closedAt || trade.openedAt)}
                </td>
                <td className="whitespace-nowrap px-3.5 py-2.5">
                  <Link
                    href={detailHref}
                    onClick={(e) => {
                      if (isTauriRuntime()) {
                        e.preventDefault();
                        window.location.assign(toTauriHref(detailHref));
                      }
                    }}
                    className="font-mono font-semibold text-slate-100 hover:text-sky-400"
                  >
                    {trade.symbol}
                  </Link>
                </td>
                <td className="whitespace-nowrap px-3.5 py-2.5">
                  <div className="flex items-center gap-1.5">
                    <Badge variant={trade.side === "LONG" ? "profit" : "loss"}>
                      {trade.side}
                    </Badge>
                    {(trade.contractType === "CALL" ||
                      trade.contractType === "PUT") && (
                      <Badge
                        variant="neutral"
                        className={
                          trade.contractType === "CALL"
                            ? "border-sky-500/30 bg-sky-500/15 text-sky-300"
                            : "border-amber-500/30 bg-amber-500/15 text-amber-300"
                        }
                      >
                        {trade.contractType}
                      </Badge>
                    )}
                    {trade.dte != null && (
                      <Badge variant="neutral" className="text-slate-300">
                        {trade.dte}DTE
                      </Badge>
                    )}
                  </div>
                </td>
                {!compact && (
                  <td className="whitespace-nowrap px-3.5 py-2.5 font-mono text-xs tabular-nums text-slate-300">
                    {trade.entryPrice != null || trade.exitPrice != null ? (
                      <span>
                        {trade.entryPrice != null
                          ? `$${trade.entryPrice.toFixed(2)}`
                          : "—"}{" "}
                        <span className="text-slate-500">→</span>{" "}
                        {trade.exitPrice != null
                          ? `$${trade.exitPrice.toFixed(2)}`
                          : "—"}
                        {trade.quantity != null && trade.quantity > 1 && (
                          <span className="ml-1 text-[10px] text-slate-500">
                            ×{trade.quantity}
                          </span>
                        )}
                      </span>
                    ) : (
                      <span className="text-slate-600">—</span>
                    )}
                  </td>
                )}
                {!compact && (
                  <td className="whitespace-nowrap px-3.5 py-2.5 text-xs text-slate-300">
                    {trade.setup ? (
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: trade.setup.color }}
                        />
                        {trade.setup.name}
                      </span>
                    ) : (
                      <span className="text-slate-600">—</span>
                    )}
                  </td>
                )}
                {!compact && (
                  <td className="px-3.5 py-2.5">
                    {tradeTags.length === 0 && tradeMistakes.length === 0 ? (
                      <span className="text-xs text-slate-600">—</span>
                    ) : (
                      <div className="flex max-w-[200px] flex-wrap gap-1">
                        {tradeTags.slice(0, 2).map((tag) => (
                          <Badge key={`t-${tag}`} variant="accent">
                            {tag}
                          </Badge>
                        ))}
                        {tradeMistakes.slice(0, 2).map((m) => (
                          <Badge key={`m-${m}`} variant="loss">
                            {m}
                          </Badge>
                        ))}
                        {tradeTags.length + tradeMistakes.length > 4 && (
                          <span className="font-mono text-[10px] text-slate-500">
                            +{tradeTags.length + tradeMistakes.length - 4}
                          </span>
                        )}
                      </div>
                    )}
                  </td>
                )}
                <td
                  className="whitespace-nowrap px-3.5 py-2.5 text-center"
                  title={flagTooltip}
                >
                  {alertCount > 0 ? (
                    <Badge variant="loss" className="gap-1">
                      <ShieldAlert className="h-3 w-3" />
                      {alertCount}
                    </Badge>
                  ) : warnCount > 0 ? (
                    <Badge className="gap-1 border-amber-500/30 bg-amber-500/15 text-amber-400">
                      <ShieldAlert className="h-3 w-3" />
                      {warnCount}
                    </Badge>
                  ) : (
                    <span className="inline-flex items-center justify-center text-emerald-500/80">
                      <ShieldCheck className="h-3.5 w-3.5" />
                    </span>
                  )}
                </td>
                {!compact && (
                  <td
                    className="whitespace-nowrap px-3.5 py-2.5 text-center"
                    title={
                      trade.aiReview
                        ? `${trade.aiReview.score}/100 — ${trade.aiReview.actionableTakeaway}`
                        : "Not analyzed yet"
                    }
                  >
                    {trade.aiReview ? (
                      <AiGradeBadge grade={trade.aiReview.grade} />
                    ) : (
                      <span className="font-mono text-xs text-slate-600">—</span>
                    )}
                  </td>
                )}
                <td className="whitespace-nowrap px-3.5 py-2.5 text-center">
                  {trade.snapshots.length > 0 ? (
                    <Link
                      href={detailHref}
                      onClick={(e) => {
                        if (isTauriRuntime()) {
                          e.preventDefault();
                          window.location.assign(toTauriHref(detailHref));
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded bg-[#151b24] px-2 py-0.5 font-mono text-xs text-sky-400 hover:bg-[#1e2633]"
                    >
                      <Camera className="h-3 w-3" />
                      {trade.snapshots.length}
                    </Link>
                  ) : (
                    <span className="font-mono text-xs text-slate-600">0</span>
                  )}
                </td>
                {!compact && (
                  <td className="whitespace-nowrap px-3.5 py-2.5 text-right font-mono text-xs tabular-nums text-slate-300">
                    {formatCurrency(trade.grossPnl, { showSign: true })}
                  </td>
                )}
                {!compact && (
                  <td className="whitespace-nowrap px-3.5 py-2.5 text-right font-mono text-xs tabular-nums text-slate-400">
                    {formatCurrency(trade.fees)}
                  </td>
                )}
                <td
                  className={cn(
                    "whitespace-nowrap px-3.5 py-2.5 text-right font-mono text-sm font-semibold tabular-nums",
                    isWin
                      ? "text-emerald-400"
                      : isLoss
                      ? "text-rose-400"
                      : "text-slate-300"
                  )}
                >
                  {formatCurrency(netPnl, { showSign: true })}
                </td>
                <td
                  className={cn(
                    "whitespace-nowrap px-3.5 py-2.5 text-right font-mono text-xs font-medium tabular-nums",
                    rMult != null && rMult > 0
                      ? "text-emerald-400"
                      : rMult != null && rMult < 0
                      ? "text-rose-400"
                      : "text-slate-500"
                  )}
                >
                  {formatRMultiple(rMult)}
                </td>
                <td className="whitespace-nowrap px-3.5 py-2.5 text-right">
                  <div className="inline-flex items-center gap-1">
                    <Link
                      href={detailHref}
                      onClick={(e) => {
                        if (isTauriRuntime()) {
                          e.preventDefault();
                          window.location.assign(toTauriHref(detailHref));
                        }
                      }}
                      className="rounded p-1.5 text-slate-400 hover:bg-[#1e2633] hover:text-sky-400"
                      title="View details"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </Link>
                    {onEdit && (
                      <button
                        type="button"
                        onClick={() => onEdit(trade)}
                        className="rounded p-1.5 text-slate-400 hover:bg-[#1e2633] hover:text-slate-100 cursor-pointer"
                        title="Edit trade"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {onDelete && (
                      <button
                        type="button"
                        onClick={() => onDelete(trade)}
                        className="rounded p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-400 cursor-pointer"
                        title="Delete trade"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
