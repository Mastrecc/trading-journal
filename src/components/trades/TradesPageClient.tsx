"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { RotateCcw, Search } from "lucide-react";
import type {
  Account,
  PlaybookSetup,
  TradeWithRelations,
} from "@/types/trading";
import { isTauriRuntime, tauriClient } from "@/lib/tauri-client";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { TradeTable } from "@/components/trades/TradeTable";
import { TradeFormDialog } from "@/components/trades/TradeFormDialog";

interface TradesPageClientProps {
  trades: TradeWithRelations[];
  accounts: Account[];
  setups: PlaybookSetup[];
  initialFilters: {
    symbol: string;
    side: string;
    setupId: string;
    from: string;
    to: string;
    flaggedOnly: boolean;
    tag: string;
  };
  onDataChanged?: () => void;
}

export function TradesPageClient({
  trades,
  accounts,
  setups,
  initialFilters,
  onDataChanged,
}: TradesPageClientProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const [symbol, setSymbol] = React.useState(initialFilters.symbol);
  const [side, setSide] = React.useState(initialFilters.side);
  const [setupId, setSetupId] = React.useState(initialFilters.setupId);
  const [from, setFrom] = React.useState(initialFilters.from);
  const [to, setTo] = React.useState(initialFilters.to);
  const [flaggedOnly, setFlaggedOnly] = React.useState(
    initialFilters.flaggedOnly
  );
  const [tag, setTag] = React.useState(initialFilters.tag);
  const [editingTrade, setEditingTrade] =
    React.useState<TradeWithRelations | null>(null);

  const applyFilters = (e?: React.FormEvent) => {
    e?.preventDefault();
    const params = new URLSearchParams(searchParams.toString());
    if (symbol.trim()) params.set("symbol", symbol.trim().toUpperCase());
    else params.delete("symbol");

    if (side && side !== "all") params.set("side", side);
    else params.delete("side");

    if (setupId && setupId !== "all") params.set("setupId", setupId);
    else params.delete("setupId");

    if (from) params.set("from", from);
    else params.delete("from");

    if (to) params.set("to", to);
    else params.delete("to");

    if (flaggedOnly) params.set("flaggedOnly", "1");
    else params.delete("flaggedOnly");

    if (tag.trim()) params.set("tag", tag.trim());
    else params.delete("tag");

    const qs = params.toString();
    router.push(qs ? `${pathname}?${qs}` : pathname);
  };

  const resetFilters = () => {
    setSymbol("");
    setSide("all");
    setSetupId("all");
    setFrom("");
    setTo("");
    setFlaggedOnly(false);
    setTag("");
    const params = new URLSearchParams();
    const accountId = searchParams.get("accountId");
    if (accountId) params.set("accountId", accountId);
    const qs = params.toString();
    router.push(qs ? `${pathname}?${qs}` : pathname);
  };

  const handleDelete = async (trade: TradeWithRelations) => {
    const confirmed = window.confirm(
      `Delete ${trade.symbol} (${trade.side}) trade and its chart snapshots?`
    );
    if (!confirmed) return;

    if (isTauriRuntime()) {
      await tauriClient.deleteTrade(trade.id);
      onDataChanged?.();
      return;
    }

    const res = await fetch(`/api/trades/${trade.id}`, {
      method: "DELETE",
    });
    if (res.ok) {
      router.refresh();
    }
  };

  return (
    <div className="space-y-4">
      <form
        onSubmit={applyFilters}
        className="flex flex-wrap items-end gap-2.5 rounded-lg border border-[#1e2633] bg-[#0f131a] p-3"
      >
        <div className="w-36">
          <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Symbol
          </label>
          <div className="relative">
            <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-slate-500" />
            <Input
              value={symbol}
              onChange={(e) => setSymbol(e.target.value.toUpperCase())}
              placeholder="SPY..."
              className="h-8 pl-8 font-mono text-xs uppercase"
            />
          </div>
        </div>

        <div className="w-28">
          <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Side
          </label>
          <Select
            value={side}
            onChange={(e) => setSide(e.target.value)}
            className="h-8 text-xs"
          >
            <option value="all">All Sides</option>
            <option value="LONG">LONG</option>
            <option value="SHORT">SHORT</option>
          </Select>
        </div>

        <div className="w-44">
          <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Setup
          </label>
          <Select
            value={setupId}
            onChange={(e) => setSetupId(e.target.value)}
            className="h-8 text-xs"
          >
            <option value="all">All Setups</option>
            {setups.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </div>

        <div className="w-36">
          <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            From
          </label>
          <Input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="h-8 font-mono text-xs"
          />
        </div>

        <div className="w-36">
          <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            To
          </label>
          <Input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="h-8 font-mono text-xs"
          />
        </div>

        <div className="w-36">
          <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Tag / Mistake
          </label>
          <Input
            value={tag}
            onChange={(e) => setTag(e.target.value)}
            placeholder="Breakout, FOMO..."
            className="h-8 text-xs"
          />
        </div>

        <label className="flex h-8 cursor-pointer items-center gap-2 rounded-md border border-[#243042] bg-[#090b0f] px-2.5 text-xs text-slate-300">
          <input
            type="checkbox"
            checked={flaggedOnly}
            onChange={(e) => setFlaggedOnly(e.target.checked)}
            className="h-3.5 w-3.5 accent-rose-500"
          />
          Flagged only
        </label>

        <Button type="submit" size="sm" variant="secondary">
          Apply
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={resetFilters}>
          <RotateCcw className="h-3.5 w-3.5" />
          Reset
        </Button>
      </form>

      <TradeTable
        trades={trades}
        onEdit={(t) => setEditingTrade(t)}
        onDelete={handleDelete}
      />

      <TradeFormDialog
        open={Boolean(editingTrade)}
        onOpenChange={(open) => {
          if (!open) setEditingTrade(null);
        }}
        accounts={accounts}
        setups={setups}
        initialTrade={editingTrade}
        onSaved={() => {
          onDataChanged?.();
          router.refresh();
        }}
      />
    </div>
  );
}
