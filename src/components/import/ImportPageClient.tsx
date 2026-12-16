"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileSpreadsheet,
  Loader2,
  UploadCloud,
} from "lucide-react";
import type { Account } from "@/types/trading";
import { formatCurrency, formatDateTime } from "@/lib/format";
import { isTauriRuntime, tauriClient } from "@/lib/tauri-client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select } from "@/components/ui/input";
import { cn } from "@/lib/utils";

interface PreviewFill {
  executedAt: string;
  side: "BUY" | "SELL";
  quantity: number;
  price: number;
  commission: number;
  fillHash: string;
}

interface PreviewTrade {
  importHash: string;
  symbol: string;
  assetType: "STOCK" | "OPTION";
  side: "LONG" | "SHORT";
  openedAt: string;
  closedAt: string | null;
  grossPnl: number;
  fees: number;
  netPnl: number;
  plannedRisk?: number | null;
  setupName?: string | null;
  tags?: string[];
  mistakes?: string[];
  selfSetupGrade?: string | null;
  emotionTag?: string | null;
  notes?: string | null;
  status: "NEW" | "DUPLICATE" | "OPEN_INCOMPLETE";
  warnings: string[];
  fills?: PreviewFill[];
  fillCount?: number;
}

interface PreviewResponse {
  mode: "preview";
  sourceFormat?: "THINKORSWIM" | "IBKR" | "TASTYTRADE" | "CHARTRECAP";
  sectionFound: string;
  summary: {
    totalFills: number;
    closedTrades: number;
    newTrades: number;
    duplicateTrades: number;
    incompletePositions: number;
    estimatedNetPnl: number;
  };
  trades: PreviewTrade[];
}

interface CommitResponse {
  mode: "commit";
  insertedCount: number;
  skippedDuplicates: number;
  skippedIncomplete: number;
  tradeIds: string[];
}

interface ImportPageClientProps {
  accounts: Account[];
  defaultAccountId: string;
}

export function ImportPageClient({
  accounts,
  defaultAccountId,
}: ImportPageClientProps) {
  const router = useRouter();
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const [accountId, setAccountId] = React.useState(
    defaultAccountId && defaultAccountId !== "all"
      ? defaultAccountId
      : accounts[0]?.id || "acc_default"
  );
  const [selectedFile, setSelectedFile] = React.useState<File | null>(null);
  const [isDragging, setIsDragging] = React.useState(false);
  const [loadingPreview, setLoadingPreview] = React.useState(false);
  const [committing, setCommitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [preview, setPreview] = React.useState<PreviewResponse | null>(null);
  const [commitResult, setCommitResult] = React.useState<CommitResponse | null>(
    null
  );
  const [selectedHashes, setSelectedHashes] = React.useState<Set<string>>(
    new Set()
  );
  const [expandedHashes, setExpandedHashes] = React.useState<Set<string>>(
    new Set()
  );

  const runPreview = React.useCallback(
    async (file: File, targetAccountId: string) => {
      setError(null);
      setCommitResult(null);
      setLoadingPreview(true);
      try {
        let typed: PreviewResponse;
        if (isTauriRuntime()) {
          const csvText = await file.text();
          const res = await tauriClient.previewCsvImport(
            csvText,
            targetAccountId
          );
          typed = {
            mode: "preview",
            sourceFormat: res.sourceFormat,
            sectionFound: res.sectionFound,
            summary: res.summary,
            trades: res.trades.map((t) => ({
              ...t,
              fills: [],
              fillCount: t.fillCount,
            })),
          };
        } else {
          const fd = new FormData();
          fd.append("file", file);
          fd.append("accountId", targetAccountId);
          fd.append("mode", "preview");

          const res = await fetch("/api/imports/thinkorswim", {
            method: "POST",
            body: fd,
          });
          const data = await res.json();
          if (!res.ok) {
            throw new Error(data.error || "Failed to parse CSV.");
          }
          typed = data as PreviewResponse;
        }

        setPreview(typed);
        setSelectedHashes(
          new Set(
            typed.trades
              .filter((t) => t.status === "NEW")
              .map((t) => t.importHash)
          )
        );
        setExpandedHashes(new Set());
      } catch (err) {
        setPreview(null);
        setError(
          err instanceof Error ? err.message : "Failed to parse CSV file."
        );
      } finally {
        setLoadingPreview(false);
      }
    },
    []
  );

  const handleFilePicked = (file: File) => {
    setSelectedFile(file);
    void runPreview(file, accountId);
  };

  const handleAccountChange = (nextId: string) => {
    setAccountId(nextId);
    if (selectedFile) {
      void runPreview(selectedFile, nextId);
    }
  };

  const toggleSelect = (hash: string) => {
    setSelectedHashes((prev) => {
      const next = new Set(prev);
      if (next.has(hash)) next.delete(hash);
      else next.add(hash);
      return next;
    });
  };

  const toggleExpand = (hash: string) => {
    setExpandedHashes((prev) => {
      const next = new Set(prev);
      if (next.has(hash)) next.delete(hash);
      else next.add(hash);
      return next;
    });
  };

  const handleCommit = async () => {
    if (!selectedFile || selectedHashes.size === 0) return;
    setError(null);
    setCommitting(true);
    try {
      let result: CommitResponse;
      if (isTauriRuntime()) {
        const csvText = await selectedFile.text();
        const res = await tauriClient.commitCsvImport(
          csvText,
          accountId,
          Array.from(selectedHashes)
        );
        result = { mode: "commit", ...res };
      } else {
        const fd = new FormData();
        fd.append("file", selectedFile);
        fd.append("accountId", accountId);
        fd.append("mode", "commit");
        fd.append(
          "selectedHashes",
          JSON.stringify(Array.from(selectedHashes))
        );

        const res = await fetch("/api/imports/thinkorswim", {
          method: "POST",
          body: fd,
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "Import commit failed.");
        }
        result = data as CommitResponse;
      }

      setCommitResult(result);
      router.refresh();
      // Refresh preview so imported trades now appear as DUPLICATE
      await runPreview(selectedFile, accountId);
      setCommitResult(result);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      setCommitting(false);
    }
  };

  const selectedNetPnl = React.useMemo(() => {
    if (!preview) return 0;
    return preview.trades
      .filter((t) => t.status === "NEW" && selectedHashes.has(t.importHash))
      .reduce((sum, t) => sum + t.netPnl, 0);
  }, [preview, selectedHashes]);

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div>
        <h1 className="text-lg font-semibold tracking-tight text-slate-100">
          Import CSV (thinkorswim, IBKR, Tastytrade &amp; ChartRecap)
        </h1>
        <p className="text-xs text-slate-400">
          Auto-detects{" "}
          <span className="font-mono text-slate-300">thinkorswim</span>,{" "}
          <span className="font-mono text-slate-300">
            Interactive Brokers (IBKR)
          </span>
          ,{" "}
          <span className="font-mono text-slate-300">Tastytrade</span>{" "}
          (Flat-to-Flat grouping) or{" "}
          <span className="font-mono text-slate-300">ChartRecap CSV</span>{" "}
          (including setups, tags, mistakes, grades, emotions &amp; notes).
        </p>
      </div>

      {/* Upload & Account Card */}
      <Card>
        <CardContent className="space-y-4 p-4">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="w-full sm:w-72">
              <label className="mb-1 block text-xs font-medium text-slate-400">
                Target Account
              </label>
              <Select
                value={accountId}
                onChange={(e) => handleAccountChange(e.target.value)}
              >
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name}
                  </option>
                ))}
              </Select>
            </div>

            {selectedFile && (
              <div className="flex items-center gap-2 rounded-md border border-[#1e2633] bg-[#090b0f] px-3 py-1.5 text-xs">
                <FileSpreadsheet className="h-4 w-4 text-sky-400" />
                <span className="font-mono text-slate-200">
                  {selectedFile.name}
                </span>
                <span className="text-slate-500">
                  ({(selectedFile.size / 1024).toFixed(1)} KB)
                </span>
              </div>
            )}
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const file = e.dataTransfer.files?.[0];
              if (file) handleFilePicked(file);
            }}
            onClick={() => fileInputRef.current?.click()}
            className={cn(
              "flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed px-6 py-8 text-center transition-colors",
              isDragging
                ? "border-sky-400 bg-sky-500/10"
                : "border-[#2a364a] bg-[#090b0f]/70 hover:border-sky-500/60 hover:bg-[#111620]"
            )}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  handleFilePicked(file);
                  e.target.value = "";
                }
              }}
            />
            {loadingPreview ? (
              <div className="flex items-center gap-2 text-sm text-sky-400">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Parsing executions &amp; grouping flat-to-flat...</span>
              </div>
            ) : (
              <>
                <UploadCloud className="mb-2 h-7 w-7 text-sky-400" />
                <p className="text-sm font-medium text-slate-200">
                  Drop thinkorswim, IBKR, Tastytrade, or ChartRecap CSV here, or
                  click to browse
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Auto-detects broker fills or closed-trade exports with
                  duplicate protection
                </p>
              </>
            )}
          </div>

          {error && (
            <div className="flex items-center gap-2 rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {commitResult && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-300">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>
                  Imported{" "}
                  <strong className="font-mono">
                    {commitResult.insertedCount}
                  </strong>{" "}
                  {commitResult.insertedCount === 1 ? "trade" : "trades"} into
                  SQLite.
                  {commitResult.skippedDuplicates > 0 &&
                    ` (${commitResult.skippedDuplicates} duplicates skipped)`}
                </span>
              </div>
              <div className="flex items-center gap-3 font-medium">
                <Link
                  href={`/trades?accountId=${accountId}`}
                  className="text-sky-300 underline hover:text-sky-200"
                >
                  View in Trade Log →
                </Link>
                <Link
                  href={`/?accountId=${accountId}`}
                  className="text-emerald-300 underline hover:text-emerald-200"
                >
                  View Dashboard →
                </Link>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Preview Summary + Table */}
      {preview && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <div className="rounded-lg border border-[#1e2633] bg-[#0f131a] p-3">
              <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Fills Parsed
              </span>
              <span className="mt-1 block font-mono text-lg font-bold text-slate-100">
                {preview.summary.totalFills}
              </span>
              <span className="font-mono text-[11px] text-slate-500">
                {preview.sectionFound}
              </span>
            </div>

            <div className="rounded-lg border border-[#1e2633] bg-[#0f131a] p-3">
              <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                New Trades
              </span>
              <span className="mt-1 block font-mono text-lg font-bold text-emerald-400">
                {preview.summary.newTrades}
              </span>
              <span className="font-mono text-[11px] text-slate-500">
                {selectedHashes.size} selected
              </span>
            </div>

            <div className="rounded-lg border border-[#1e2633] bg-[#0f131a] p-3">
              <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Duplicates
              </span>
              <span className="mt-1 block font-mono text-lg font-bold text-slate-400">
                {preview.summary.duplicateTrades}
              </span>
              <span className="font-mono text-[11px] text-slate-500">
                Auto-skipped
              </span>
            </div>

            <div className="rounded-lg border border-[#1e2633] bg-[#0f131a] p-3">
              <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Open / Partial
              </span>
              <span className="mt-1 block font-mono text-lg font-bold text-amber-400">
                {preview.summary.incompletePositions}
              </span>
              <span className="font-mono text-[11px] text-slate-500">
                Not flat yet
              </span>
            </div>

            <div className="rounded-lg border border-[#1e2633] bg-[#0f131a] p-3">
              <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Selected Net P&amp;L
              </span>
              <span
                className={cn(
                  "mt-1 block font-mono text-lg font-bold tabular-nums",
                  selectedNetPnl > 0
                    ? "text-emerald-400"
                    : selectedNetPnl < 0
                    ? "text-rose-400"
                    : "text-slate-200"
                )}
              >
                {formatCurrency(selectedNetPnl, { showSign: true })}
              </span>
              <span className="font-mono text-[11px] text-slate-500">
                Net after fees
              </span>
            </div>
          </div>

          <Card>
            <CardHeader>
              <div className="flex items-center gap-2.5">
                <CardTitle>
                  Import Preview ({preview.trades.length})
                </CardTitle>
                <Badge variant="accent">
                  {preview.sourceFormat === "CHARTRECAP"
                    ? "ChartRecap CSV"
                    : preview.sourceFormat === "IBKR"
                    ? "Interactive Brokers (IBKR)"
                    : preview.sourceFormat === "TASTYTRADE"
                    ? "Tastytrade"
                    : "thinkorswim"}
                </Badge>
              </div>
              <Button
                size="sm"
                disabled={selectedHashes.size === 0 || committing}
                onClick={handleCommit}
              >
                {committing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Import {selectedHashes.size}{" "}
                {selectedHashes.size === 1 ? "Trade" : "Trades"}
              </Button>
            </CardHeader>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-[#1e2633] bg-[#0b0e14] text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    <th className="w-10 px-3 py-2.5"></th>
                    <th className="w-8 px-2 py-2.5"></th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5">Symbol</th>
                    <th className="px-3 py-2.5">Type</th>
                    <th className="px-3 py-2.5">Side</th>
                    <th className="px-3 py-2.5">Window</th>
                    <th className="px-3 py-2.5 text-center">Fills</th>
                    <th className="px-3 py-2.5 text-right">Gross</th>
                    <th className="px-3 py-2.5 text-right">Fees</th>
                    <th className="px-3 py-2.5 text-right">Net P&amp;L</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1e2633]/70">
                  {preview.trades.map((trade) => {
                    const isNew = trade.status === "NEW";
                    const isExpanded = expandedHashes.has(trade.importHash);
                    const isSelected = selectedHashes.has(trade.importHash);

                    return (
                      <React.Fragment key={trade.importHash}>
                        <tr
                          className={cn(
                            "transition-colors hover:bg-[#151b24]/60",
                            !isNew && "opacity-65"
                          )}
                        >
                          <td className="px-3 py-2.5 text-center">
                            <input
                              type="checkbox"
                              disabled={!isNew}
                              checked={isSelected}
                              onChange={() => toggleSelect(trade.importHash)}
                              className="h-4 w-4 cursor-pointer rounded border-[#243042] bg-[#090b0f] accent-sky-500 disabled:cursor-not-allowed"
                            />
                          </td>
                          <td className="px-2 py-2.5">
                            <button
                              type="button"
                              onClick={() => toggleExpand(trade.importHash)}
                              className="rounded p-1 text-slate-400 hover:bg-[#1e2633] hover:text-slate-100 cursor-pointer"
                              aria-label="Toggle fills"
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5">
                            {trade.status === "NEW" && (
                              <Badge variant="profit">NEW</Badge>
                            )}
                            {trade.status === "DUPLICATE" && (
                              <Badge variant="neutral">DUPLICATE</Badge>
                            )}
                            {trade.status === "OPEN_INCOMPLETE" && (
                              <Badge className="border-amber-500/30 bg-amber-500/15 text-amber-400">
                                OPEN
                              </Badge>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 font-mono font-semibold text-slate-100">
                            {trade.symbol}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5">
                            <Badge variant="accent">{trade.assetType}</Badge>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5">
                            <Badge
                              variant={
                                trade.side === "LONG" ? "profit" : "loss"
                              }
                            >
                              {trade.side}
                            </Badge>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs text-slate-400">
                            {formatDateTime(trade.openedAt)} →{" "}
                            {trade.closedAt
                              ? formatDateTime(trade.closedAt)
                              : "OPEN"}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-center font-mono text-xs text-slate-300">
                            {trade.fills?.length || trade.fillCount || 0}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-xs tabular-nums text-slate-300">
                            {trade.status === "OPEN_INCOMPLETE"
                              ? "—"
                              : formatCurrency(trade.grossPnl, {
                                  showSign: true,
                                })}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-xs tabular-nums text-slate-400">
                            {formatCurrency(trade.fees)}
                          </td>
                          <td
                            className={cn(
                              "whitespace-nowrap px-3 py-2.5 text-right font-mono text-sm font-semibold tabular-nums",
                              trade.status === "OPEN_INCOMPLETE"
                                ? "text-slate-500"
                                : trade.netPnl > 0
                                ? "text-emerald-400"
                                : trade.netPnl < 0
                                ? "text-rose-400"
                                : "text-slate-300"
                            )}
                          >
                            {trade.status === "OPEN_INCOMPLETE"
                              ? "—"
                              : formatCurrency(trade.netPnl, {
                                  showSign: true,
                                })}
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-[#090b0f]/90">
                            <td colSpan={11} className="px-8 py-3">
                              {trade.warnings.length > 0 && (
                                <div className="mb-2 text-xs text-amber-400">
                                  {trade.warnings.join(" · ")}
                                </div>
                              )}
                              {trade.fills && trade.fills.length > 0 ? (
                                <table className="w-full border-collapse text-xs">
                                  <thead>
                                    <tr className="border-b border-[#1e2633] text-[10px] uppercase tracking-wider text-slate-500">
                                      <th className="py-1.5 text-left">
                                        Exec Time
                                      </th>
                                      <th className="py-1.5 text-left">Side</th>
                                      <th className="py-1.5 text-right">Qty</th>
                                      <th className="py-1.5 text-right">
                                        Price
                                      </th>
                                      <th className="py-1.5 text-right">
                                        Fees
                                      </th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-[#1e2633]/50 font-mono">
                                    {trade.fills.map((f, idx) => (
                                      <tr key={`${f.fillHash}-${idx}`}>
                                        <td className="py-1.5 text-slate-400">
                                          {formatDateTime(f.executedAt)}
                                        </td>
                                        <td className="py-1.5">
                                          <span
                                            className={
                                              f.side === "BUY"
                                                ? "text-emerald-400"
                                                : "text-rose-400"
                                            }
                                          >
                                            {f.side}
                                          </span>
                                        </td>
                                        <td className="py-1.5 text-right text-slate-200">
                                          {f.quantity}
                                        </td>
                                        <td className="py-1.5 text-right text-slate-200">
                                          {formatCurrency(f.price)}
                                        </td>
                                        <td className="py-1.5 text-right text-slate-400">
                                          {formatCurrency(f.commission)}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              ) : (
                                <div className="space-y-2 text-xs">
                                  <div className="flex flex-wrap items-center gap-2">
                                    {trade.setupName && (
                                      <Badge variant="neutral">
                                        Setup: {trade.setupName}
                                      </Badge>
                                    )}
                                    {trade.selfSetupGrade && (
                                      <Badge variant="profit">
                                        Grade: {trade.selfSetupGrade}
                                      </Badge>
                                    )}
                                    {trade.emotionTag && (
                                      <Badge variant="accent">
                                        Emotion: {trade.emotionTag}
                                      </Badge>
                                    )}
                                    {trade.plannedRisk != null && (
                                      <Badge variant="neutral">
                                        1R: {formatCurrency(trade.plannedRisk)}
                                      </Badge>
                                    )}
                                    {(trade.tags ?? []).map((tag) => (
                                      <Badge key={`t-${tag}`} variant="accent">
                                        #{tag}
                                      </Badge>
                                    ))}
                                    {(trade.mistakes ?? []).map((m) => (
                                      <Badge key={`m-${m}`} variant="loss">
                                        ! {m}
                                      </Badge>
                                    ))}
                                  </div>
                                  {trade.notes && (
                                    <p className="text-slate-300">
                                      <span className="font-semibold text-slate-400">
                                        Notes:{" "}
                                      </span>
                                      {trade.notes}
                                    </p>
                                  )}
                                </div>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
