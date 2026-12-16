"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  BrainCircuit,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ListChecks,
  Loader2,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import type { Account } from "@/types/trading";
import { formatCurrency, formatDateTime } from "@/lib/format";
import {
  isMissingApiKeyError,
  isTauriRuntime,
  tauriClient,
} from "@/lib/tauri-client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface CoachReviewItem {
  id: string;
  accountId: string;
  periodType: "DAILY" | "WEEKLY";
  periodStart: string;
  periodEnd: string;
  mindsetScore: number;
  emotionalDiagnosis: string;
  behavioralLeaks: string[];
  strengths: string[];
  actionPlan: string[];
  tradeCount: number;
  netPnlSnapshot: number;
  model: string;
  createdAt: string;
}

interface CoachPageClientProps {
  accounts: Account[];
  defaultAccountId: string;
  initialReviews: CoachReviewItem[];
  initialAnchorDate: string;
}

function addDays(isoDate: string, delta: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

function getWeekBounds(isoDate: string): { start: string; end: string } {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = day === 0 ? -6 : 1 - day;
  const start = addDays(isoDate, diffToMonday);
  const end = addDays(start, 6);
  return { start, end };
}

export function CoachPageClient({
  accounts,
  defaultAccountId,
  initialReviews,
  initialAnchorDate,
}: CoachPageClientProps) {
  const router = useRouter();
  const [accountId, setAccountId] = React.useState(
    defaultAccountId && defaultAccountId !== "all"
      ? defaultAccountId
      : accounts[0]?.id || "acc_default"
  );
  const [periodType, setPeriodType] = React.useState<"DAILY" | "WEEKLY">(
    "DAILY"
  );
  const [anchorDate, setAnchorDate] = React.useState(initialAnchorDate);
  const [reviews, setReviews] = React.useState<CoachReviewItem[]>(initialReviews);
  const [generating, setGenerating] = React.useState(false);
  const [error, setError] = React.useState<{
    message: string;
    code?: string;
  } | null>(null);

  const { periodStart, periodEnd } = React.useMemo(() => {
    if (periodType === "DAILY") {
      return { periodStart: anchorDate, periodEnd: anchorDate };
    }
    const bounds = getWeekBounds(anchorDate);
    return { periodStart: bounds.start, periodEnd: bounds.end };
  }, [periodType, anchorDate]);

  const activeReview = React.useMemo(
    () =>
      reviews.find(
        (r) =>
          r.accountId === accountId &&
          r.periodType === periodType &&
          r.periodStart === periodStart &&
          r.periodEnd === periodEnd
      ) ?? null,
    [reviews, accountId, periodType, periodStart, periodEnd]
  );

  const shiftPeriod = (direction: -1 | 1) => {
    const step = periodType === "DAILY" ? 1 : 7;
    setAnchorDate((prev) => addDays(prev, direction * step));
  };

  const handleGenerate = async () => {
    setError(null);
    setGenerating(true);
    try {
      let generated: CoachReviewItem;
      if (isTauriRuntime()) {
        generated = await tauriClient.generateCoachReview({
          accountId,
          periodType,
          periodStart,
          periodEnd,
        });
      } else {
        const res = await fetch("/api/coach/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            accountId,
            periodType,
            periodStart,
            periodEnd,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          setError({
            message: data.error || "Failed to generate coaching review.",
            code: data.code,
          });
          return;
        }
        generated = data.review as CoachReviewItem;
      }

      setReviews((prev) => [
        generated,
        ...prev.filter(
          (r) =>
            !(
              r.accountId === generated.accountId &&
              r.periodType === generated.periodType &&
              r.periodStart === generated.periodStart &&
              r.periodEnd === generated.periodEnd
            )
        ),
      ]);
      router.refresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError({
        message: msg,
        code: isMissingApiKeyError(msg) ? "MISSING_API_KEY" : undefined,
      });
    } finally {
      setGenerating(false);
    }
  };

  const accountHistory = React.useMemo(
    () => reviews.filter((r) => r.accountId === accountId),
    [reviews, accountId]
  );

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div>
        <h1 className="text-lg font-semibold tracking-tight text-slate-100">
          AI Psychology &amp; Performance Coach
        </h1>
        <p className="text-xs text-slate-400">
          Daily &amp; weekly behavioral diagnosis built from your execution
          timeline, trade intervals, R-compliance, emotions, and discipline
          flags (works with or without chart screenshots).
        </p>
      </div>

      {/* Controls Bar */}
      <Card>
        <CardContent className="flex flex-wrap items-end justify-between gap-3 p-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-56">
              <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Account
              </label>
              <Select
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                className="h-9 text-xs"
              >
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name}
                  </option>
                ))}
              </Select>
            </div>

            <div>
              <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Period
              </label>
              <div className="grid h-9 grid-cols-2 gap-1 rounded-md border border-[#243042] bg-[#090b0f] p-0.5">
                <button
                  type="button"
                  onClick={() => setPeriodType("DAILY")}
                  className={cn(
                    "cursor-pointer rounded px-3 text-xs font-medium transition-colors",
                    periodType === "DAILY"
                      ? "bg-[#151b24] text-sky-400"
                      : "text-slate-400 hover:text-slate-200"
                  )}
                >
                  Daily
                </button>
                <button
                  type="button"
                  onClick={() => setPeriodType("WEEKLY")}
                  className={cn(
                    "cursor-pointer rounded px-3 text-xs font-medium transition-colors",
                    periodType === "WEEKLY"
                      ? "bg-[#151b24] text-sky-400"
                      : "text-slate-400 hover:text-slate-200"
                  )}
                >
                  Weekly
                </button>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                {periodType === "DAILY" ? "Session Date" : "Week Range"}
              </label>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => shiftPeriod(-1)}
                  className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-md border border-[#243042] bg-[#090b0f] text-slate-300 hover:bg-[#151b24]"
                  aria-label="Previous period"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <Input
                  type="date"
                  value={anchorDate}
                  onChange={(e) => {
                    if (e.target.value) setAnchorDate(e.target.value);
                  }}
                  className="h-9 w-40 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={() => shiftPeriod(1)}
                  className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-md border border-[#243042] bg-[#090b0f] text-slate-300 hover:bg-[#151b24]"
                  aria-label="Next period"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>

            {periodType === "WEEKLY" && (
              <div className="pb-2 font-mono text-xs text-slate-400">
                {periodStart} → {periodEnd}
              </div>
            )}
          </div>

          <Button
            onClick={handleGenerate}
            disabled={generating}
            variant={activeReview ? "secondary" : "default"}
          >
            {generating ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : activeReview ? (
              <RefreshCw className="h-4 w-4" />
            ) : (
              <Sparkles className="h-4 w-4" />
            )}
            {generating
              ? "Analyzing Behavior..."
              : activeReview
              ? "Regenerate Coaching"
              : "Generate AI Coaching"}
          </Button>
        </CardContent>
      </Card>

      {error && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-300">
          <div>
            <p className="font-medium">{error.message}</p>
            {error.code === "MISSING_API_KEY" && !isTauriRuntime() && (
              <p className="mt-1 text-amber-200/80">
                Add{" "}
                <code className="rounded bg-black/40 px-1.5 py-0.5 font-mono">
                  GEMINI_API_KEY=...
                </code>{" "}
                to <code className="font-mono">.env.local</code> and restart the
                dev server.
              </p>
            )}
          </div>
          {error.code === "MISSING_API_KEY" && (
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

      {/* Active Coaching Report */}
      {!activeReview ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-14 text-center">
            <BrainCircuit className="mb-3 h-9 w-9 text-sky-400/70" />
            <p className="text-sm font-medium text-slate-200">
              No coaching review for{" "}
              <span className="font-mono text-sky-400">
                {periodType === "DAILY"
                  ? periodStart
                  : `${periodStart} → ${periodEnd}`}
              </span>
            </p>
            <p className="mt-1 max-w-md text-xs text-slate-500">
              Click &ldquo;Generate AI Coaching&rdquo; to audit your pacing,
              streaks, risk compliance, emotions, and discipline flags for this{" "}
              {periodType.toLowerCase()} window.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {/* Mindset Score & Diagnosis */}
          <Card>
            <CardContent className="space-y-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#1e2633] pb-4">
                <div className="flex items-center gap-4">
                  <div
                    className={cn(
                      "flex h-16 w-16 flex-col items-center justify-center rounded-xl border font-mono",
                      activeReview.mindsetScore >= 80
                        ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-400"
                        : activeReview.mindsetScore >= 60
                        ? "border-amber-500/40 bg-amber-500/15 text-amber-400"
                        : "border-rose-500/40 bg-rose-500/15 text-rose-400"
                    )}
                  >
                    <span className="text-2xl font-bold leading-none">
                      {activeReview.mindsetScore}
                    </span>
                    <span className="mt-0.5 text-[10px] opacity-80">
                      / 100
                    </span>
                  </div>

                  <div>
                    <div className="flex items-center gap-2">
                      <Badge variant="accent">{activeReview.periodType}</Badge>
                      <span className="font-mono text-xs text-slate-300">
                        {activeReview.periodType === "DAILY"
                          ? activeReview.periodStart
                          : `${activeReview.periodStart} → ${activeReview.periodEnd}`}
                      </span>
                    </div>
                    <h2 className="mt-1 text-base font-semibold text-slate-100">
                      Mindset &amp; Discipline Score
                    </h2>
                    <span className="font-mono text-[11px] text-slate-500">
                      {activeReview.model} ·{" "}
                      {formatDateTime(activeReview.createdAt)}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-6 rounded-lg border border-[#1e2633] bg-[#090b0f] px-4 py-2.5">
                  <div>
                    <span className="block text-[10px] uppercase tracking-wider text-slate-500">
                      Trades
                    </span>
                    <span className="font-mono text-sm font-bold text-slate-100">
                      {activeReview.tradeCount}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[10px] uppercase tracking-wider text-slate-500">
                      Session Net P&amp;L
                    </span>
                    <span
                      className={cn(
                        "font-mono text-sm font-bold tabular-nums",
                        activeReview.netPnlSnapshot >= 0
                          ? "text-emerald-400"
                          : "text-rose-400"
                      )}
                    >
                      {formatCurrency(activeReview.netPnlSnapshot, {
                        showSign: true,
                      })}
                    </span>
                  </div>
                </div>
              </div>

              <div>
                <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Emotional &amp; Behavioral Diagnosis
                </span>
                <p className="text-sm leading-relaxed text-slate-200">
                  {activeReview.emotionalDiagnosis}
                </p>
              </div>
            </CardContent>
          </Card>

          {/* 3-Column Actionable Breakdown */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-rose-400" />
                  <CardTitle className="text-rose-300">
                    Behavioral Leaks
                  </CardTitle>
                </div>
              </CardHeader>
              <CardContent>
                <ul className="space-y-2.5">
                  {activeReview.behavioralLeaks.map((item, idx) => (
                    <li
                      key={idx}
                      className="flex items-start gap-2 text-xs leading-relaxed text-slate-200"
                    >
                      <span className="mt-0.5 font-mono text-rose-400">•</span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  <CardTitle className="text-emerald-300">Strengths</CardTitle>
                </div>
              </CardHeader>
              <CardContent>
                <ul className="space-y-2.5">
                  {activeReview.strengths.map((item, idx) => (
                    <li
                      key={idx}
                      className="flex items-start gap-2 text-xs leading-relaxed text-slate-200"
                    >
                      <span className="mt-0.5 font-mono text-emerald-400">
                        •
                      </span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <ListChecks className="h-4 w-4 text-sky-400" />
                  <CardTitle className="text-sky-300">
                    Next Session Action Plan
                  </CardTitle>
                </div>
              </CardHeader>
              <CardContent>
                <ul className="space-y-2.5">
                  {activeReview.actionPlan.map((item, idx) => (
                    <li
                      key={idx}
                      className="flex items-start gap-2 text-xs leading-relaxed text-slate-200"
                    >
                      <span className="mt-0.5 font-mono text-sky-400">
                        {idx + 1}.
                      </span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {/* Coaching History */}
      {accountHistory.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Coaching History ({accountHistory.length})</CardTitle>
            <span className="text-xs text-slate-500">
              Click any entry to inspect
            </span>
          </CardHeader>
          <div className="divide-y divide-[#1e2633]/70">
            {accountHistory.map((item) => {
              const isSelected =
                item.periodType === periodType &&
                item.periodStart === periodStart &&
                item.periodEnd === periodEnd;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setPeriodType(item.periodType);
                    setAnchorDate(item.periodStart);
                  }}
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-[#151b24]/70",
                    isSelected && "bg-[#151b24]"
                  )}
                >
                  <div className="flex items-center gap-3">
                    <span
                      className={cn(
                        "inline-flex h-7 w-9 items-center justify-center rounded border font-mono text-xs font-bold",
                        item.mindsetScore >= 80
                          ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-400"
                          : item.mindsetScore >= 60
                          ? "border-amber-500/40 bg-amber-500/15 text-amber-400"
                          : "border-rose-500/40 bg-rose-500/15 text-rose-400"
                      )}
                    >
                      {item.mindsetScore}
                    </span>
                    <div>
                      <div className="flex items-center gap-2">
                        <Badge variant="accent">{item.periodType}</Badge>
                        <span className="font-mono text-xs font-medium text-slate-200">
                          {item.periodType === "DAILY"
                            ? item.periodStart
                            : `${item.periodStart} → ${item.periodEnd}`}
                        </span>
                      </div>
                      <p className="mt-0.5 line-clamp-1 text-xs text-slate-400">
                        {item.emotionalDiagnosis}
                      </p>
                    </div>
                  </div>

                  <div className="shrink-0 text-right font-mono text-xs">
                    <span
                      className={cn(
                        "block font-semibold",
                        item.netPnlSnapshot >= 0
                          ? "text-emerald-400"
                          : "text-rose-400"
                      )}
                    >
                      {formatCurrency(item.netPnlSnapshot, { showSign: true })}
                    </span>
                    <span className="text-[10px] text-slate-500">
                      {item.tradeCount} trades
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </Card>
      )}
    </div>
  );
}
