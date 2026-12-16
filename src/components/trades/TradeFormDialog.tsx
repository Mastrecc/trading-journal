"use client";

import * as React from "react";
import { Loader2, Sparkles, X } from "lucide-react";
import type {
  Account,
  ContractType,
  EmotionTag,
  PlaybookSetup,
  SelfSetupGrade,
  TradeSide,
  TradeWithRelations,
} from "@/types/trading";
import {
  QUICK_MISTAKE_TAGS,
  QUICK_SETUP_TAGS,
  SELF_SETUP_GRADES,
  parseJsonStringArray,
  type SnapshotInput,
} from "@/lib/validations/trade";
import { calculateNetPnl, calculateRMultiple } from "@/lib/metrics";
import { formatCurrency, formatRMultiple } from "@/lib/format";
import { parseSetupRules } from "@/lib/validations/setup";
import {
  isMissingApiKeyError,
  isTauriRuntime,
  tauriClient,
} from "@/lib/tauri-client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogHeader } from "@/components/ui/dialog";
import { Input, Select, Textarea } from "@/components/ui/input";
import { ChartPasteZone } from "@/components/trades/ChartPasteZone";
import { cn } from "@/lib/utils";

interface TradeFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accounts: Account[];
  setups: PlaybookSetup[];
  defaultAccountId?: string;
  initialTrade?: TradeWithRelations | null;
  onSaved?: () => void;
}

const EMOTION_CHIP_OPTIONS: { value: EmotionTag; label: string }[] = [
  { value: "CALM", label: "Calm" },
  { value: "FOCUSED", label: "Focused" },
  { value: "NERVOUS", label: "Nervous" },
  { value: "RUSHED", label: "Rushed" },
  { value: "OVERCONFIDENT", label: "Overconfident" },
  { value: "HESITANT", label: "Hesitant" },
];

const GRADE_LABEL: Record<SelfSetupGrade, string> = {
  EXCELLENT: "Excellent",
  GOOD: "Good",
  AVERAGE: "Average",
  POOR: "Poor",
  BAD: "Bad",
};

function toLocalDatetimeInput(iso?: string | null): string {
  const date = iso ? new Date(iso) : new Date();
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate()
  )}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function TradeFormBody({
  onOpenChange,
  accounts,
  setups,
  defaultAccountId,
  initialTrade,
  onSaved,
}: Omit<TradeFormDialogProps, "open">) {
  const isEditing = Boolean(initialTrade);

  const [accountId, setAccountId] = React.useState(() =>
    initialTrade
      ? initialTrade.accountId
      : defaultAccountId && defaultAccountId !== "all"
      ? defaultAccountId
      : accounts[0]?.id || "acc_default"
  );
  const [setupId, setSetupId] = React.useState(
    () => initialTrade?.setupId ?? ""
  );
  const [symbol, setSymbol] = React.useState(() => initialTrade?.symbol ?? "");
  const [side, setSide] = React.useState<TradeSide>(
    () => initialTrade?.side ?? "LONG"
  );
  const [openedAt, setOpenedAt] = React.useState(() =>
    toLocalDatetimeInput(initialTrade?.openedAt)
  );
  const [closedAt, setClosedAt] = React.useState(() =>
    initialTrade
      ? initialTrade.closedAt
        ? toLocalDatetimeInput(initialTrade.closedAt)
        : ""
      : toLocalDatetimeInput()
  );
  const [grossPnl, setGrossPnl] = React.useState(() =>
    initialTrade ? String(initialTrade.grossPnl) : ""
  );
  const [assetType, setAssetType] = React.useState<"OPTION" | "STOCK">(() =>
    initialTrade?.contractType === "STOCK" ? "STOCK" : "OPTION"
  );
  const [contractType, setContractType] = React.useState<ContractType>(
    () => initialTrade?.contractType ?? "CALL"
  );
  const [dte, setDte] = React.useState<string>(() =>
    initialTrade?.dte != null ? String(initialTrade.dte) : "0"
  );
  const [contracts, setContracts] = React.useState(() =>
    initialTrade?.quantity != null ? String(initialTrade.quantity) : "1"
  );
  const [entryPrice, setEntryPrice] = React.useState(() =>
    initialTrade?.entryPrice != null ? String(initialTrade.entryPrice) : ""
  );
  const [exitPrice, setExitPrice] = React.useState(() =>
    initialTrade?.exitPrice != null ? String(initialTrade.exitPrice) : ""
  );
  const [fees, setFees] = React.useState(() =>
    initialTrade ? String(initialTrade.fees) : "0"
  );
  const [plannedRisk, setPlannedRisk] = React.useState(() =>
    initialTrade?.plannedRisk != null ? String(initialTrade.plannedRisk) : ""
  );
  const [emotionTag, setEmotionTag] = React.useState<string>(
    () => initialTrade?.emotionTag ?? ""
  );
  const [selfSetupGrade, setSelfSetupGrade] = React.useState<string>(
    () => initialTrade?.selfSetupGrade ?? ""
  );
  const [tags, setTags] = React.useState<string[]>(() =>
    parseJsonStringArray(initialTrade?.tags)
  );
  const [mistakes, setMistakes] = React.useState<string[]>(() =>
    parseJsonStringArray(initialTrade?.mistakes)
  );
  const [tagInput, setTagInput] = React.useState("");
  const [suggestedTags, setSuggestedTags] = React.useState<string[]>([]);
  const [suggestedMistakes, setSuggestedMistakes] = React.useState<string[]>([]);
  const [suggestingTags, setSuggestingTags] = React.useState(false);
  const [notes, setNotes] = React.useState(() => initialTrade?.notes ?? "");
  const [snapshots, setSnapshots] = React.useState<SnapshotInput[]>(() =>
    initialTrade
      ? initialTrade.snapshots.map((s) => ({
          filePath: s.filePath,
          stage: s.stage,
          timeframe: s.timeframe,
        }))
      : []
  );
  const [submitting, setSubmitting] = React.useState(false);
  const [extractingAi, setExtractingAi] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const handleAutoFillFromChart = async () => {
    if (snapshots.length === 0) return;
    setError(null);
    setExtractingAi(true);
    try {
      const res = await fetch("/api/ai/extract-chart", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filePath: snapshots[0].filePath }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to extract chart metadata.");
      }

      const ext = data.extracted as {
        symbol: string | null;
        side: TradeSide | null;
        timeframe: string | null;
        notesHint: string | null;
      };

      if (ext.symbol && !symbol.trim()) {
        setSymbol(ext.symbol.toUpperCase());
      }
      if (ext.side) {
        setSide(ext.side);
      }
      if (ext.timeframe) {
        setSnapshots((prev) =>
          prev.map((s, idx) =>
            idx === 0 ? { ...s, timeframe: ext.timeframe! } : s
          )
        );
      }
      if (ext.notesHint && !notes.trim()) {
        setNotes(ext.notesHint);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Vision extraction failed."
      );
    } finally {
      setExtractingAi(false);
    }
  };

  const selectedSetup = React.useMemo(
    () => setups.find((s) => s.id === setupId) ?? null,
    [setups, setupId]
  );
  const selectedSetupRules = React.useMemo(
    () => parseSetupRules(selectedSetup?.rules),
    [selectedSetup]
  );

  const recalculateGrossFromPrices = (
    nextEntry: string,
    nextExit: string,
    nextQty: string,
    nextAsset: "OPTION" | "STOCK",
    nextSide: TradeSide
  ) => {
    if (nextEntry.trim() === "" || nextExit.trim() === "") return;
    const ep = Number(nextEntry);
    const xp = Number(nextExit);
    const q = Math.abs(Number(nextQty) || 0);
    if (!Number.isFinite(ep) || !Number.isFinite(xp) || q <= 0) return;

    const multiplier = nextAsset === "OPTION" ? 100 : 1;
    const diff = nextSide === "LONG" ? xp - ep : ep - xp;
    const computed = Number((diff * q * multiplier).toFixed(2));
    setGrossPnl(String(computed));
  };

  const parsedGross = Number(grossPnl) || 0;
  const parsedFees = Number(fees) || 0;
  const parsedRisk = plannedRisk.trim() ? Number(plannedRisk) : null;
  const liveNetPnl = calculateNetPnl(parsedGross, parsedFees);
  const liveR = calculateRMultiple(
    liveNetPnl,
    parsedRisk && !Number.isNaN(parsedRisk) ? parsedRisk : null
  );

  const toggleTag = (tag: string) => {
    setTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  };

  const toggleMistake = (mistake: string) => {
    setMistakes((prev) =>
      prev.includes(mistake)
        ? prev.filter((m) => m !== mistake)
        : [...prev, mistake]
    );
  };

  const addCustomTag = () => {
    const trimmed = tagInput.trim();
    if (!trimmed) return;
    if (!tags.includes(trimmed)) {
      setTags((prev) => [...prev, trimmed]);
    }
    setTagInput("");
  };

  const handleSuggestTags = async () => {
    setError(null);
    setSuggestingTags(true);
    try {
      let sug: {
        tags: string[];
        mistakes: string[];
        emotionTag: EmotionTag | null;
        selfSetupGrade: SelfSetupGrade | null;
      };

      if (isTauriRuntime()) {
        const res = await tauriClient.suggestTags({
          symbol: symbol.trim().toUpperCase(),
          side,
          grossPnl: grossPnl.trim() ? Number(grossPnl) : null,
          plannedRisk: plannedRisk.trim() ? Number(plannedRisk) : null,
          setupName: selectedSetup?.name ?? null,
          notes: notes.trim() || null,
          filePath: snapshots[0]?.filePath ?? null,
        });
        sug = {
          tags: res.tags,
          mistakes: res.mistakes,
          emotionTag: (res.emotionTag as EmotionTag | null) ?? null,
          selfSetupGrade: (res.selfSetupGrade as SelfSetupGrade | null) ?? null,
        };
      } else {
        const res = await fetch("/api/ai/suggest-tags", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            symbol: symbol.trim().toUpperCase(),
            side,
            grossPnl: grossPnl.trim() ? Number(grossPnl) : null,
            fees: fees.trim() ? Number(fees) : null,
            plannedRisk: plannedRisk.trim() ? Number(plannedRisk) : null,
            setupName: selectedSetup?.name ?? null,
            notes: notes.trim() || null,
            filePath: snapshots[0]?.filePath ?? null,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(
            data.code === "MISSING_API_KEY"
              ? `MISSING_API_KEY: ${data.error}`
              : data.error || "Failed to suggest tags."
          );
        }
        sug = data.suggestions;
      }

      setSuggestedTags(sug.tags.filter((t) => !tags.includes(t)));
      setSuggestedMistakes(sug.mistakes.filter((m) => !mistakes.includes(m)));
      if (sug.emotionTag && !emotionTag) {
        setEmotionTag(sug.emotionTag);
      }
      if (sug.selfSetupGrade && !selfSetupGrade) {
        setSelfSetupGrade(sug.selfSetupGrade);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      setSuggestingTags(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!symbol.trim()) {
      setError("Symbol is required.");
      return;
    }
    if (grossPnl.trim() === "" || Number.isNaN(Number(grossPnl))) {
      setError("Gross P&L must be a valid number.");
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        accountId,
        setupId: setupId || null,
        symbol: symbol.trim().toUpperCase(),
        side,
        contractType,
        dte:
          assetType === "OPTION" && dte.trim() !== ""
            ? Math.max(0, Math.round(Number(dte)))
            : null,
        openedAt: new Date(openedAt).toISOString(),
        closedAt: closedAt ? new Date(closedAt).toISOString() : null,
        grossPnl: Number(grossPnl),
        fees: Number(fees) || 0,
        entryPrice: entryPrice.trim() ? Number(entryPrice) : null,
        exitPrice: exitPrice.trim() ? Number(exitPrice) : null,
        quantity: contracts.trim() ? Number(contracts) : null,
        plannedRisk: plannedRisk.trim() ? Number(plannedRisk) : null,
        tags,
        mistakes,
        selfSetupGrade: (selfSetupGrade || null) as SelfSetupGrade | null,
        emotionTag: (emotionTag || null) as EmotionTag | null,
        notes: notes.trim() || null,
        snapshots,
      };

      if (isTauriRuntime()) {
        if (isEditing) {
          await tauriClient.updateTrade({
            id: initialTrade!.id,
            ...payload,
          });
        } else {
          await tauriClient.createTrade(payload);
        }
      } else {
        const url = isEditing
          ? `/api/trades/${initialTrade!.id}`
          : "/api/trades";
        const method = isEditing ? "PATCH" : "POST";

        const res = await fetch(url, {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "Failed to save trade.");
        }
      }

      onOpenChange(false);
      onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <DialogHeader
        title={
          isEditing ? `Edit Trade · ${initialTrade?.symbol}` : "Log New Trade"
        }
        subtitle="Capture execution metrics & paste chart screenshots (Ctrl+V)"
        onClose={() => onOpenChange(false)}
      />

      <form
        onSubmit={handleSubmit}
        className="flex flex-col space-y-4 overflow-y-auto px-5 py-4"
      >
        {/* Live P&L & R Preview Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#1e2633] bg-[#090b0f] px-4 py-2.5">
          <div className="flex items-center gap-6">
            <div>
              <span className="block text-[10px] uppercase tracking-wider text-slate-500">
                Net P&amp;L
              </span>
              <span
                className={cn(
                  "font-mono text-base font-bold tabular-nums",
                  liveNetPnl > 0
                    ? "text-emerald-400"
                    : liveNetPnl < 0
                    ? "text-rose-400"
                    : "text-slate-200"
                )}
              >
                {formatCurrency(liveNetPnl, { showSign: true })}
              </span>
            </div>
            <div>
              <span className="block text-[10px] uppercase tracking-wider text-slate-500">
                R-Multiple
              </span>
              <span
                className={cn(
                  "font-mono text-base font-bold tabular-nums",
                  liveR != null && liveR > 0
                    ? "text-emerald-400"
                    : liveR != null && liveR < 0
                    ? "text-rose-400"
                    : "text-slate-400"
                )}
              >
                {formatRMultiple(liveR)}
              </span>
            </div>
          </div>
          <span className="text-xs text-slate-500">
            Formula: Net = Gross − Fees
          </span>
        </div>

        {/* Row 1: Symbol, Side, Account, Setup */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Symbol *
            </label>
            <Input
              value={symbol}
              onChange={(e) => setSymbol(e.target.value.toUpperCase())}
              placeholder="SPY, NVDA, /ES"
              className="font-mono uppercase"
              autoFocus
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Side *
            </label>
            <div className="grid h-9 grid-cols-2 gap-1 rounded-md border border-[#243042] bg-[#090b0f] p-0.5">
              <button
                type="button"
                onClick={() => {
                  setSide("LONG");
                  recalculateGrossFromPrices(
                    entryPrice,
                    exitPrice,
                    contracts,
                    assetType,
                    "LONG"
                  );
                }}
                className={cn(
                  "cursor-pointer rounded font-mono text-xs font-semibold transition-colors",
                  side === "LONG"
                    ? "border border-emerald-500/40 bg-emerald-500/20 text-emerald-400"
                    : "text-slate-400 hover:text-slate-200"
                )}
              >
                LONG
              </button>
              <button
                type="button"
                onClick={() => {
                  setSide("SHORT");
                  recalculateGrossFromPrices(
                    entryPrice,
                    exitPrice,
                    contracts,
                    assetType,
                    "SHORT"
                  );
                }}
                className={cn(
                  "cursor-pointer rounded font-mono text-xs font-semibold transition-colors",
                  side === "SHORT"
                    ? "border border-rose-500/40 bg-rose-500/20 text-rose-400"
                    : "text-slate-400 hover:text-slate-200"
                )}
              >
                SHORT
              </button>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Account
            </label>
            <Select
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
            >
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name}
                </option>
              ))}
            </Select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Playbook Setup
            </label>
            <Select
              value={setupId}
              onChange={(e) => setSetupId(e.target.value)}
            >
              <option value="">No setup</option>
              {setups.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </div>
        </div>

        {/* Playbook Checklist Quick Reference */}
        {selectedSetup &&
          (selectedSetupRules.length > 0 || selectedSetup.targetR != null) && (
            <div className="rounded-lg border border-[#1e2633] bg-[#090b0f] px-3.5 py-2.5">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: selectedSetup.color }}
                  />
                  {selectedSetup.name} Checklist
                </span>
                {selectedSetup.targetR != null && (
                  <span className="font-mono text-[11px] text-sky-400">
                    Target {selectedSetup.targetR.toFixed(1)}R
                  </span>
                )}
              </div>
              {selectedSetupRules.length > 0 && (
                <ul className="space-y-0.5 text-xs text-slate-400">
                  {selectedSetupRules.map((rule, idx) => (
                    <li key={`${rule}-${idx}`} className="flex gap-1.5">
                      <span className="text-sky-400">▸</span>
                      <span>{rule}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

        {/* Entry / Exit Price Calculator (Auto-computes Gross P&L) */}
        <div className="grid grid-cols-2 gap-3 rounded-lg border border-[#1e2633] bg-[#090b0f]/70 p-3 sm:grid-cols-6">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-400">
              Instrument
            </label>
            <Select
              value={assetType}
              onChange={(e) => {
                const next = e.target.value as "OPTION" | "STOCK";
                setAssetType(next);
                if (next === "STOCK") {
                  setContractType("STOCK");
                } else if (contractType === "STOCK") {
                  setContractType("CALL");
                }
                recalculateGrossFromPrices(
                  entryPrice,
                  exitPrice,
                  contracts,
                  next,
                  side
                );
              }}
              className="h-8 font-mono text-xs"
            >
              <option value="OPTION">Option (×100)</option>
              <option value="STOCK">Stock (×1)</option>
            </Select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-400">
              Option Type
            </label>
            {assetType === "OPTION" ? (
              <div className="grid h-8 grid-cols-2 gap-1 rounded-md border border-[#243042] bg-[#090b0f] p-0.5">
                <button
                  type="button"
                  onClick={() => setContractType("CALL")}
                  className={cn(
                    "cursor-pointer rounded font-mono text-xs font-semibold transition-colors",
                    contractType === "CALL"
                      ? "border border-emerald-500/40 bg-emerald-500/20 text-emerald-400"
                      : "text-slate-400 hover:text-slate-200"
                  )}
                >
                  CALL
                </button>
                <button
                  type="button"
                  onClick={() => setContractType("PUT")}
                  className={cn(
                    "cursor-pointer rounded font-mono text-xs font-semibold transition-colors",
                    contractType === "PUT"
                      ? "border border-amber-500/40 bg-amber-500/20 text-amber-300"
                      : "text-slate-400 hover:text-slate-200"
                  )}
                >
                  PUT
                </button>
              </div>
            ) : (
              <div className="flex h-8 items-center rounded-md border border-[#1e2633] bg-[#090b0f] px-2.5 font-mono text-xs text-slate-500">
                STOCK
              </div>
            )}
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-400">
              DTE
            </label>
            {assetType === "OPTION" ? (
              <div className="flex items-center gap-1">
                <Input
                  type="number"
                  step="1"
                  min="0"
                  value={dte}
                  onChange={(e) => setDte(e.target.value)}
                  placeholder="0"
                  className="h-8 font-mono text-xs"
                />
                <span className="font-mono text-[10px] text-slate-400">
                  DTE
                </span>
              </div>
            ) : (
              <div className="flex h-8 items-center rounded-md border border-[#1e2633] bg-[#090b0f] px-2.5 font-mono text-xs text-slate-500">
                —
              </div>
            )}
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-400">
              {assetType === "OPTION" ? "Contracts" : "Shares"}
            </label>
            <Input
              type="number"
              step="1"
              min="1"
              value={contracts}
              onChange={(e) => {
                const next = e.target.value;
                setContracts(next);
                recalculateGrossFromPrices(
                  entryPrice,
                  exitPrice,
                  next,
                  assetType,
                  side
                );
              }}
              placeholder="1"
              className="h-8 font-mono text-xs"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-400">
              Entry Price ($)
            </label>
            <Input
              type="number"
              step="0.01"
              min="0"
              value={entryPrice}
              onChange={(e) => {
                const next = e.target.value;
                setEntryPrice(next);
                recalculateGrossFromPrices(
                  next,
                  exitPrice,
                  contracts,
                  assetType,
                  side
                );
              }}
              placeholder="1.85"
              className="h-8 font-mono text-xs"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-400">
              Exit Price ($)
            </label>
            <Input
              type="number"
              step="0.01"
              min="0"
              value={exitPrice}
              onChange={(e) => {
                const next = e.target.value;
                setExitPrice(next);
                recalculateGrossFromPrices(
                  entryPrice,
                  next,
                  contracts,
                  assetType,
                  side
                );
              }}
              placeholder="3.45"
              className="h-8 font-mono text-xs"
            />
          </div>
        </div>

        {/* Row 2: Financials */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Gross P&amp;L ($) *
            </label>
            <Input
              type="number"
              step="0.01"
              value={grossPnl}
              onChange={(e) => setGrossPnl(e.target.value)}
              placeholder="250.00 or -120.50"
              className="font-mono"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Fees / Commissions ($)
            </label>
            <Input
              type="number"
              step="0.01"
              min="0"
              value={fees}
              onChange={(e) => setFees(e.target.value)}
              placeholder="2.60"
              className="font-mono"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Planned Risk / 1R ($)
            </label>
            <Input
              type="number"
              step="0.01"
              min="0"
              value={plannedRisk}
              onChange={(e) => setPlannedRisk(e.target.value)}
              placeholder="100.00"
              className="font-mono"
            />
          </div>
        </div>

        {/* Row 3: Timestamps */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Opened At *
            </label>
            <Input
              type="datetime-local"
              value={openedAt}
              onChange={(e) => setOpenedAt(e.target.value)}
              className="font-mono text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Closed At
            </label>
            <Input
              type="datetime-local"
              value={closedAt}
              onChange={(e) => setClosedAt(e.target.value)}
              className="font-mono text-xs"
            />
          </div>
        </div>

        {/* ChartRecap-style Tags, Mistakes, Setup Grade & Emotional State */}
        <div className="space-y-3 rounded-lg border border-[#1e2633] bg-[#090b0f] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Tags, Mistakes &amp; Mindset
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={suggestingTags}
              onClick={handleSuggestTags}
              className="h-7 px-2.5 text-[11px] text-sky-400"
            >
              {suggestingTags ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Sparkles className="h-3 w-3" />
              )}
              {suggestingTags ? "Suggesting..." : "Suggest tags"}
            </Button>
          </div>

          <Input
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addCustomTag();
              }
            }}
            placeholder="Add a tag and press Enter..."
            className="h-8 text-xs"
          />

          {/* Selected tags & mistakes */}
          {(tags.length > 0 || mistakes.length > 0) && (
            <div className="flex flex-wrap gap-1.5">
              {tags.map((tag) => (
                <span
                  key={`sel-tag-${tag}`}
                  className="inline-flex items-center gap-1 rounded-full border border-sky-500/40 bg-sky-500/15 px-2.5 py-0.5 text-[11px] font-medium text-sky-300"
                >
                  {tag}
                  <button
                    type="button"
                    onClick={() => toggleTag(tag)}
                    className="cursor-pointer hover:text-white"
                    aria-label={`Remove ${tag}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
              {mistakes.map((m) => (
                <span
                  key={`sel-mis-${m}`}
                  className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-medium text-rose-300"
                >
                  {m}
                  <button
                    type="button"
                    onClick={() => toggleMistake(m)}
                    className="cursor-pointer hover:text-white"
                    aria-label={`Remove ${m}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {/* AI Suggested Chips */}
          {(suggestedTags.length > 0 || suggestedMistakes.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5 rounded border border-sky-500/20 bg-sky-500/5 px-2.5 py-2">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-sky-400">
                AI Suggestions:
              </span>
              {suggestedTags.map((tag) => (
                <button
                  key={`sug-tag-${tag}`}
                  type="button"
                  onClick={() => {
                    if (!tags.includes(tag)) setTags((prev) => [...prev, tag]);
                    setSuggestedTags((prev) => prev.filter((t) => t !== tag));
                  }}
                  className="cursor-pointer rounded-full border border-dashed border-sky-400/50 px-2 py-0.5 text-[11px] text-sky-300 hover:bg-sky-500/20"
                >
                  + {tag}
                </button>
              ))}
              {suggestedMistakes.map((m) => (
                <button
                  key={`sug-mis-${m}`}
                  type="button"
                  onClick={() => {
                    if (!mistakes.includes(m))
                      setMistakes((prev) => [...prev, m]);
                    setSuggestedMistakes((prev) => prev.filter((x) => x !== m));
                  }}
                  className="cursor-pointer rounded-full border border-dashed border-rose-400/50 px-2 py-0.5 text-[11px] text-rose-300 hover:bg-rose-500/20"
                >
                  + {m}
                </button>
              ))}
            </div>
          )}

          {/* Quick Setups */}
          <div>
            <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Setups
            </span>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_SETUP_TAGS.map((tag) => {
                const active = tags.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => toggleTag(tag)}
                    className={cn(
                      "cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] transition-colors",
                      active
                        ? "border-sky-500/50 bg-sky-500/20 text-sky-300"
                        : "border-[#243042] bg-[#0f131a] text-slate-400 hover:border-slate-500 hover:text-slate-200"
                    )}
                  >
                    {tag}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Quick Mistakes */}
          <div>
            <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Mistakes
            </span>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_MISTAKE_TAGS.map((m) => {
                const active = mistakes.includes(m);
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => toggleMistake(m)}
                    className={cn(
                      "cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] transition-colors",
                      active
                        ? "border-rose-500/50 bg-rose-500/20 text-rose-300"
                        : "border-[#243042] bg-[#0f131a] text-slate-400 hover:border-rose-500/40 hover:text-rose-200"
                    )}
                  >
                    {m}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Setup Grade & Emotional State */}
          <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2">
            <div>
              <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Setup Grade
              </span>
              <div className="flex flex-wrap gap-1">
                {SELF_SETUP_GRADES.map((g) => {
                  const active = selfSetupGrade === g;
                  return (
                    <button
                      key={g}
                      type="button"
                      onClick={() => setSelfSetupGrade(active ? "" : g)}
                      className={cn(
                        "cursor-pointer rounded border px-2 py-1 text-[11px] font-medium transition-colors",
                        active
                          ? g === "EXCELLENT" || g === "GOOD"
                            ? "border-emerald-500/50 bg-emerald-500/20 text-emerald-300"
                            : g === "AVERAGE"
                            ? "border-amber-500/50 bg-amber-500/20 text-amber-300"
                            : "border-rose-500/50 bg-rose-500/20 text-rose-300"
                          : "border-[#243042] bg-[#0f131a] text-slate-400 hover:text-slate-200"
                      )}
                    >
                      {GRADE_LABEL[g]}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Emotional State
              </span>
              <div className="flex flex-wrap gap-1">
                {EMOTION_CHIP_OPTIONS.map((opt) => {
                  const active = emotionTag === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        setEmotionTag(active ? "" : opt.value)
                      }
                      className={cn(
                        "cursor-pointer rounded border px-2 py-1 text-[11px] font-medium transition-colors",
                        active
                          ? opt.value === "CALM" || opt.value === "FOCUSED"
                            ? "border-emerald-500/50 bg-emerald-500/20 text-emerald-300"
                            : "border-amber-500/50 bg-amber-500/20 text-amber-300"
                          : "border-[#243042] bg-[#0f131a] text-slate-400 hover:text-slate-200"
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* Chart Paste Zone */}
        <div>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <label className="block text-xs font-medium text-slate-400">
              Chart Snapshots
            </label>
            {snapshots.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={extractingAi}
                onClick={handleAutoFillFromChart}
                className="h-7 px-2.5 text-[11px] text-sky-400"
              >
                {extractingAi ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Sparkles className="h-3 w-3" />
                )}
                {extractingAi ? "Reading Chart..." : "Auto-fill from Chart (AI)"}
              </Button>
            )}
          </div>
          <ChartPasteZone
            snapshots={snapshots}
            onChange={setSnapshots}
            listenGlobalPaste={true}
          />
        </div>

        {/* Notes */}
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-400">
            Execution Notes &amp; Lessons
          </label>
          <Textarea
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Why did you enter? Did you follow your stop and target rules?"
          />
        </div>

        {error && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
            <span>{error}</span>
            {isMissingApiKeyError(error) && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => window.dispatchEvent(new CustomEvent("open-settings"))}
                className="h-6 px-2 text-[11px] text-amber-300"
              >
                Open Settings
              </Button>
            )}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-[#1e2633] pt-3">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
            {isEditing ? "Save Changes" : "Save Trade"}
          </Button>
        </div>
      </form>
    </>
  );
}

export function TradeFormDialog({
  open,
  onOpenChange,
  accounts,
  setups,
  defaultAccountId,
  initialTrade,
  onSaved,
}: TradeFormDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} maxWidthClass="max-w-3xl">
      {open && (
        <TradeFormBody
          key={initialTrade?.id ?? "new"}
          onOpenChange={onOpenChange}
          accounts={accounts}
          setups={setups}
          defaultAccountId={defaultAccountId}
          initialTrade={initialTrade}
          onSaved={onSaved}
        />
      )}
    </Dialog>
  );
}
