"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  CheckSquare,
  Loader2,
  Maximize2,
  Pencil,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import type {
  Account,
  PlaybookSetup,
  TradeWithRelations,
} from "@/types/trading";
import { calculateNetPnl, calculateRMultiple } from "@/lib/metrics";
import { formatCurrency, formatDateTime, formatRMultiple } from "@/lib/format";
import { parseSetupRules } from "@/lib/validations/setup";
import { parseJsonStringArray } from "@/lib/validations/trade";
import {
  isMissingApiKeyError,
  isTauriRuntime,
  resolveSnapshotSrc,
  tauriClient,
} from "@/lib/tauri-client";
import { AiGradeBadge } from "@/components/trades/AiGradeBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SnapshotLightbox } from "@/components/trades/SnapshotLightbox";
import { TradeFormDialog } from "@/components/trades/TradeFormDialog";
import { cn } from "@/lib/utils";

interface TradeDetailClientProps {
  trade: TradeWithRelations;
  accounts: Account[];
  setups: PlaybookSetup[];
  onDataChanged?: () => void;
}

export function TradeDetailClient({
  trade,
  accounts,
  setups,
  onDataChanged,
}: TradeDetailClientProps) {
  const router = useRouter();
  const [editOpen, setEditOpen] = React.useState(false);
  const [lightboxIdx, setLightboxIdx] = React.useState<number | null>(null);
  const [analyzingAi, setAnalyzingAi] = React.useState(false);
  const [aiError, setAiError] = React.useState<{
    message: string;
    code?: string;
  } | null>(null);

  const netPnl = calculateNetPnl(trade.grossPnl, trade.fees);
  const rMult = calculateRMultiple(netPnl, trade.plannedRisk);
  const setupRules = parseSetupRules(trade.setup?.rules);
  const flags = trade.flags ?? [];
  const aiReview = trade.aiReview ?? null;
  const tradeTags = parseJsonStringArray(trade.tags);
  const tradeMistakes = parseJsonStringArray(trade.mistakes);

  const handleAnalyzeWithGemini = async () => {
    setAiError(null);
    setAnalyzingAi(true);
    try {
      if (isTauriRuntime()) {
        await tauriClient.analyzeTrade(trade.id);
        onDataChanged?.();
        router.refresh();
        return;
      }

      const res = await fetch(`/api/trades/${trade.id}/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) {
        setAiError({
          message: data.error || "Failed to analyze trade with Gemini.",
          code: data.code,
        });
        return;
      }
      router.refresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAiError({
        message: msg,
        code: isMissingApiKeyError(msg) ? "MISSING_API_KEY" : undefined,
      });
    } finally {
      setAnalyzingAi(false);
    }
  };

  const handleDelete = async () => {
    const confirmed = window.confirm(
      `Delete ${trade.symbol} (${trade.side}) trade and its chart snapshots?`
    );
    if (!confirmed) return;

    if (isTauriRuntime()) {
      await tauriClient.deleteTrade(trade.id);
      router.push("/trades");
      return;
    }

    const res = await fetch(`/api/trades/${trade.id}`, {
      method: "DELETE",
    });
    if (res.ok) {
      router.push("/trades");
      router.refresh();
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      {/* Top Breadcrumb & Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            href="/trades"
            className="inline-flex items-center gap-1.5 rounded-md border border-[#243042] bg-[#0f131a] px-2.5 py-1.5 text-xs text-slate-300 hover:bg-[#151b24] hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Trades
          </Link>
          <div className="flex items-center gap-2.5">
            <h1 className="font-mono text-xl font-bold text-slate-100">
              {trade.symbol}
            </h1>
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
              <Badge variant="neutral">{trade.dte}DTE</Badge>
            )}
            {trade.selfSetupGrade && (
              <Badge
                variant={
                  trade.selfSetupGrade === "EXCELLENT" ||
                  trade.selfSetupGrade === "GOOD"
                    ? "profit"
                    : trade.selfSetupGrade === "AVERAGE"
                    ? "neutral"
                    : "loss"
                }
              >
                Grade: {trade.selfSetupGrade}
              </Badge>
            )}
            {trade.emotionTag && (
              <Badge
                variant={
                  trade.emotionTag === "CALM" || trade.emotionTag === "FOCUSED"
                    ? "profit"
                    : trade.emotionTag === "FOMO" ||
                      trade.emotionTag === "REVENGE" ||
                      trade.emotionTag === "OVERCONFIDENT"
                    ? "loss"
                    : "neutral"
                }
              >
                {trade.emotionTag}
              </Badge>
            )}
            {trade.setup && (
              <Badge variant="neutral">
                <span
                  className="mr-1.5 inline-block h-2 w-2 rounded-full"
                  style={{ backgroundColor: trade.setup.color }}
                />
                {trade.setup.name}
              </Badge>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setEditOpen(true)}
          >
            <Pencil className="h-3.5 w-3.5" />
            Edit Trade
          </Button>
          <Button size="sm" variant="danger" onClick={handleDelete}>
            <Trash2 className="h-3.5 w-3.5" />
            Delete
          </Button>
        </div>
      </div>

      {/* Metrics Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
        <div className="rounded-lg border border-[#1e2633] bg-[#0f131a] p-3.5">
          <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Net P&amp;L
          </span>
          <span
            className={cn(
              "mt-1 block font-mono text-xl font-bold tabular-nums",
              netPnl > 0
                ? "text-emerald-400"
                : netPnl < 0
                ? "text-rose-400"
                : "text-slate-100"
            )}
          >
            {formatCurrency(netPnl, { showSign: true })}
          </span>
        </div>

        <div className="rounded-lg border border-[#1e2633] bg-[#0f131a] p-3.5">
          <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            R-Multiple
          </span>
          <span
            className={cn(
              "mt-1 block font-mono text-xl font-bold tabular-nums",
              rMult != null && rMult > 0
                ? "text-emerald-400"
                : rMult != null && rMult < 0
                ? "text-rose-400"
                : "text-slate-400"
            )}
          >
            {formatRMultiple(rMult)}
          </span>
        </div>

        <div className="rounded-lg border border-[#1e2633] bg-[#0f131a] p-3.5">
          <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Entry → Exit
          </span>
          <span className="mt-1 block font-mono text-sm font-semibold tabular-nums text-slate-200">
            {trade.entryPrice != null ? `$${trade.entryPrice.toFixed(2)}` : "—"}{" "}
            <span className="text-slate-500">→</span>{" "}
            {trade.exitPrice != null ? `$${trade.exitPrice.toFixed(2)}` : "—"}
          </span>
          <span className="font-mono text-xs text-slate-500">
            Qty: {trade.quantity ?? "—"}
          </span>
        </div>

        <div className="rounded-lg border border-[#1e2633] bg-[#0f131a] p-3.5">
          <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Gross / Fees
          </span>
          <span className="mt-1 block font-mono text-sm font-semibold tabular-nums text-slate-200">
            {formatCurrency(trade.grossPnl, { showSign: true })}
          </span>
          <span className="font-mono text-xs text-slate-500">
            Fees: {formatCurrency(trade.fees)}
          </span>
        </div>

        <div className="rounded-lg border border-[#1e2633] bg-[#0f131a] p-3.5">
          <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Planned Risk (1R)
          </span>
          <span className="mt-1 block font-mono text-sm font-semibold tabular-nums text-slate-200">
            {trade.plannedRisk != null ? formatCurrency(trade.plannedRisk) : "—"}
          </span>
          <span className="font-mono text-xs text-slate-500">
            {trade.account?.name ?? trade.accountId}
          </span>
        </div>

        <div className="rounded-lg border border-[#1e2633] bg-[#0f131a] p-3.5">
          <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Session Window
          </span>
          <span className="mt-1 block font-mono text-xs text-slate-200">
            In: {formatDateTime(trade.openedAt)}
          </span>
          <span className="font-mono text-xs text-slate-400">
            Out: {formatDateTime(trade.closedAt)}
          </span>
        </div>
      </div>

      {/* Tags & Mistakes */}
      {(tradeTags.length > 0 || tradeMistakes.length > 0) && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#1e2633] bg-[#0f131a] px-4 py-2.5">
          {tradeTags.map((tag) => (
            <Badge key={`tag-${tag}`} variant="accent">
              #{tag}
            </Badge>
          ))}
          {tradeMistakes.map((mistake) => (
            <Badge key={`mis-${mistake}`} variant="loss">
              ! {mistake}
            </Badge>
          ))}
        </div>
      )}

      {/* Discipline Flags & Playbook Checklist */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              {flags.some((f) => f.severity === "ALERT") ? (
                <ShieldAlert className="h-4 w-4 text-rose-400" />
              ) : (
                <ShieldCheck className="h-4 w-4 text-emerald-400" />
              )}
              <CardTitle>Discipline Flags ({flags.length})</CardTitle>
            </div>
          </CardHeader>
          <CardContent>
            {flags.length === 0 ? (
              <p className="text-xs text-emerald-400/90">
                Clean execution — no discipline flags triggered for this trade.
              </p>
            ) : (
              <ul className="space-y-2">
                {flags.map((flag) => (
                  <li
                    key={flag.id}
                    className="flex items-start justify-between gap-3 rounded-md border border-[#1e2633] bg-[#090b0f] px-3 py-2 text-xs"
                  >
                    <div className="space-y-0.5">
                      <span className="font-mono font-semibold text-slate-200">
                        {flag.code}
                      </span>
                      <p className="text-slate-400">{flag.message}</p>
                    </div>
                    <Badge
                      variant={
                        flag.severity === "ALERT"
                          ? "loss"
                          : flag.severity === "INFO"
                          ? "accent"
                          : "neutral"
                      }
                      className={
                        flag.severity === "WARN"
                          ? "border-amber-500/30 bg-amber-500/15 text-amber-400"
                          : undefined
                      }
                    >
                      {flag.severity}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <CheckSquare className="h-4 w-4 text-sky-400" />
              <CardTitle>
                Playbook Checklist
                {trade.setup ? ` · ${trade.setup.name}` : ""}
              </CardTitle>
            </div>
            {trade.setup?.targetR != null && (
              <Badge variant="accent">
                Target {trade.setup.targetR.toFixed(1)}R
              </Badge>
            )}
          </CardHeader>
          <CardContent>
            {!trade.setup ? (
              <p className="text-xs text-slate-500">
                No playbook setup linked. Edit this trade to assign a setup.
              </p>
            ) : setupRules.length === 0 ? (
              <p className="text-xs text-slate-500">
                No checklist rules configured for {trade.setup.name}.{" "}
                <Link
                  href="/playbooks"
                  className="text-sky-400 underline hover:text-sky-300"
                >
                  Edit in Playbooks
                </Link>
              </p>
            ) : (
              <ul className="space-y-1.5">
                {setupRules.map((rule, idx) => (
                  <li
                    key={`${rule}-${idx}`}
                    className="flex items-start gap-2 text-xs text-slate-300"
                  >
                    <span className="font-mono text-sky-400">▸</span>
                    <span>{rule}</span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {/* AI Chart Recap */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-sky-400" />
            <CardTitle>AI Chart Recap (Gemini Multimodal)</CardTitle>
          </div>
          <Button
            size="sm"
            variant={aiReview ? "secondary" : "default"}
            disabled={analyzingAi}
            onClick={handleAnalyzeWithGemini}
          >
            {analyzingAi ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : aiReview ? (
              <RefreshCw className="h-3.5 w-3.5" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            {analyzingAi
              ? "Analyzing Charts..."
              : aiReview
              ? "Re-analyze"
              : "Analyze with Gemini"}
          </Button>
        </CardHeader>

        <CardContent className="space-y-4">
          {aiError && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-300">
              <div>
                <p className="font-medium">{aiError.message}</p>
                {aiError.code === "MISSING_API_KEY" && !isTauriRuntime() && (
                  <p className="mt-1 text-amber-200/80">
                    Add{" "}
                    <code className="rounded bg-black/40 px-1.5 py-0.5 font-mono">
                      GEMINI_API_KEY=your_key_here
                    </code>{" "}
                    to <code className="font-mono">.env.local</code> and restart{" "}
                    <code className="font-mono">npm run dev</code>.
                  </p>
                )}
              </div>
              {aiError.code === "MISSING_API_KEY" && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    window.dispatchEvent(new CustomEvent("open-settings"))
                  }
                  className="h-7 text-xs text-amber-200"
                >
                  Open Settings
                </Button>
              )}
            </div>
          )}

          {!aiReview ? (
            <p className="text-xs text-slate-400">
              {trade.snapshots.length === 0
                ? "Click \"Analyze with Gemini\" to run a quantitative & behavioral audit (A–F) using execution fills, hold time, R-metrics, playbook rules, and discipline flags."
                : "Click \"Analyze with Gemini\" to grade this execution (A–F) against its chart snapshots, playbook rules, and discipline flags."}
            </p>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#1e2633] bg-[#090b0f] px-4 py-3">
                <div className="flex items-center gap-3">
                  <AiGradeBadge
                    grade={aiReview.grade}
                    score={aiReview.score}
                    size="lg"
                  />
                  <div>
                    <span className="block text-xs font-semibold text-slate-200">
                      Execution Audit Score
                    </span>
                    <span className="font-mono text-[11px] text-slate-500">
                      {aiReview.model} · {aiReview.snapshotCount}{" "}
                      {aiReview.snapshotCount === 1 ? "snapshot" : "snapshots"}{" "}
                      · {formatDateTime(aiReview.createdAt)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="rounded-lg border border-[#1e2633] bg-[#090b0f] p-3">
                  <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Structure &amp; Liquidity
                  </span>
                  <p className="text-xs leading-relaxed text-slate-200">
                    {aiReview.structureRead}
                  </p>
                </div>

                <div className="rounded-lg border border-[#1e2633] bg-[#090b0f] p-3">
                  <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Entry Quality
                  </span>
                  <p className="text-xs leading-relaxed text-slate-200">
                    {aiReview.entryQuality}
                  </p>
                </div>

                <div className="rounded-lg border border-[#1e2633] bg-[#090b0f] p-3">
                  <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Playbook Alignment
                  </span>
                  <p className="text-xs leading-relaxed text-slate-200">
                    {aiReview.playbookAlignment}
                  </p>
                </div>

                <div className="rounded-lg border border-[#1e2633] bg-[#090b0f] p-3">
                  <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Before / After Narrative
                  </span>
                  <p className="text-xs leading-relaxed text-slate-200">
                    {aiReview.beforeAfterNarrative}
                  </p>
                </div>
              </div>

              <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-4 py-3">
                <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-sky-400">
                  Actionable Takeaway
                </span>
                <p className="text-xs leading-relaxed text-slate-100">
                  {aiReview.actionableTakeaway}
                </p>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Chart Snapshots Gallery */}
      <Card>
        <CardHeader>
          <CardTitle>
            Chart Snapshots ({trade.snapshots.length})
          </CardTitle>
          <span className="text-xs text-slate-500">
            Click any chart to inspect full-screen
          </span>
        </CardHeader>
        <CardContent>
          {trade.snapshots.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-[#1e2633] py-10 text-center">
              <p className="text-sm text-slate-400">
                No chart snapshots attached to this trade.
              </p>
              <Button
                size="sm"
                variant="outline"
                className="mt-3"
                onClick={() => setEditOpen(true)}
              >
                Add Chart Snapshot (Ctrl+V)
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {trade.snapshots.map((snap, idx) => (
                <div
                  key={snap.id}
                  className="group overflow-hidden rounded-lg border border-[#1e2633] bg-[#090b0f]"
                >
                  <div
                    onClick={() => setLightboxIdx(idx)}
                    className="relative aspect-video w-full cursor-pointer bg-black"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={resolveSnapshotSrc(snap.filePath)}
                      alt={`${trade.symbol} ${snap.stage}`}
                      className="h-full w-full object-contain transition-transform duration-200 group-hover:scale-[1.01]"
                    />
                    <div className="absolute top-2 right-2 rounded bg-black/70 p-1.5 text-slate-300 opacity-0 transition-opacity group-hover:opacity-100">
                      <Maximize2 className="h-3.5 w-3.5" />
                    </div>
                  </div>
                  <div className="flex items-center justify-between border-t border-[#1e2633] px-3 py-2">
                    <div className="flex items-center gap-2">
                      <Badge variant="accent">{snap.stage}</Badge>
                      <Badge variant="neutral">{snap.timeframe}</Badge>
                    </div>
                    <span className="font-mono text-[11px] text-slate-500">
                      {formatDateTime(snap.createdAt)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Execution Fills (when imported from broker CSV) */}
      {trade.fills && trade.fills.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>
              Execution Fills ({trade.fills.length})
            </CardTitle>
            <span className="font-mono text-xs text-slate-500">
              Flat-to-Flat Broker Executions
            </span>
          </CardHeader>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#1e2633] bg-[#0b0e14] text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  <th className="px-4 py-2">Exec Time</th>
                  <th className="px-4 py-2">Side</th>
                  <th className="px-4 py-2 text-right">Qty</th>
                  <th className="px-4 py-2 text-right">Price</th>
                  <th className="px-4 py-2 text-right">Commission</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1e2633]/70 font-mono">
                {trade.fills.map((fill) => (
                  <tr key={fill.id} className="hover:bg-[#151b24]/50">
                    <td className="px-4 py-2 text-slate-400">
                      {formatDateTime(fill.executedAt)}
                    </td>
                    <td className="px-4 py-2">
                      <Badge variant={fill.side === "BUY" ? "profit" : "loss"}>
                        {fill.side}
                      </Badge>
                    </td>
                    <td className="px-4 py-2 text-right text-slate-200">
                      {fill.quantity}
                    </td>
                    <td className="px-4 py-2 text-right text-slate-200">
                      {formatCurrency(fill.price)}
                    </td>
                    <td className="px-4 py-2 text-right text-slate-400">
                      {formatCurrency(fill.commission)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Notes */}
      <Card>
        <CardHeader>
          <CardTitle>Execution Notes &amp; Post-Trade Review</CardTitle>
        </CardHeader>
        <CardContent>
          {trade.notes ? (
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-200">
              {trade.notes}
            </p>
          ) : (
            <p className="text-xs text-slate-500">No notes recorded.</p>
          )}
        </CardContent>
      </Card>

      <SnapshotLightbox
        snapshots={trade.snapshots}
        initialIndex={lightboxIdx}
        onClose={() => setLightboxIdx(null)}
      />

      <TradeFormDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        accounts={accounts}
        setups={setups}
        initialTrade={trade}
        onSaved={() => {
          onDataChanged?.();
          router.refresh();
        }}
      />
    </div>
  );
}
