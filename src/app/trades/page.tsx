"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import type {
  Account,
  PlaybookSetup,
  TradeWithRelations,
} from "@/types/trading";
import { isTauriRuntime, tauriClient } from "@/lib/tauri-client";
import { parseJsonStringArray } from "@/lib/validations/trade";
import { AppShell } from "@/components/layout/AppShell";
import { TradesPageClient } from "@/components/trades/TradesPageClient";

function TradesContent() {
  const searchParams = useSearchParams();
  const selectedAccountId = searchParams.get("accountId") || "all";
  const symbol = searchParams.get("symbol") || "";
  const side = searchParams.get("side") || "all";
  const setupId = searchParams.get("setupId") || "all";
  const from = searchParams.get("from") || "";
  const to = searchParams.get("to") || "";
  const flaggedOnly = searchParams.get("flaggedOnly") === "1";
  const tag = searchParams.get("tag") || "";

  const [accounts, setAccounts] = React.useState<Account[]>([]);
  const [setups, setSetups] = React.useState<PlaybookSetup[]>([]);
  const [trades, setTrades] = React.useState<TradeWithRelations[]>([]);
  const [loading, setLoading] = React.useState(true);

  const loadData = React.useCallback(async () => {
    try {
      if (isTauriRuntime()) {
        const [accts, stps, trds] = await Promise.all([
          tauriClient.listAccounts(),
          tauriClient.listPlaybooks(),
          tauriClient.listTrades({
            accountId: selectedAccountId,
            symbol: symbol || undefined,
            side: side !== "all" ? side : undefined,
            setupId: setupId !== "all" ? setupId : undefined,
            from: from || undefined,
            to: to || undefined,
            flaggedOnly,
            tag: tag || undefined,
          }),
        ]);
        setAccounts(accts);
        setSetups(stps);
        setTrades(trds);
      } else {
        const qs = new URLSearchParams();
        if (selectedAccountId !== "all") qs.set("accountId", selectedAccountId);
        if (symbol) qs.set("symbol", symbol);
        if (side !== "all") qs.set("side", side);
        if (setupId !== "all") qs.set("setupId", setupId);
        if (from) qs.set("from", from);
        if (to) qs.set("to", to);

        const [accRes, stpRes, trdRes] = await Promise.all([
          fetch("/api/accounts").then((r) => r.json()),
          fetch("/api/setups").then((r) => r.json()),
          fetch(`/api/trades?${qs.toString()}`).then((r) => r.json()),
        ]);
        let list: TradeWithRelations[] = trdRes.trades ?? [];
        if (flaggedOnly) {
          list = list.filter((t) =>
            (t.flags ?? []).some(
              (f) => f.severity === "ALERT" || f.severity === "WARN"
            )
          );
        }
        if (tag.trim()) {
          const q = tag.trim().toLowerCase();
          list = list.filter((t) =>
            [
              ...parseJsonStringArray(t.tags),
              ...parseJsonStringArray(t.mistakes),
            ].some((x) => x.toLowerCase().includes(q))
          );
        }
        setAccounts(accRes.accounts ?? []);
        setSetups(stpRes.setups ?? []);
        setTrades(list);
      }
    } finally {
      setLoading(false);
    }
  }, [selectedAccountId, symbol, side, setupId, from, to, flaggedOnly, tag]);

  React.useEffect(() => {
    void loadData();
    const handler = () => void loadData();
    window.addEventListener("journal-data-updated", handler);
    return () => window.removeEventListener("journal-data-updated", handler);
  }, [loadData]);

  return (
    <AppShell
      accounts={accounts}
      setups={setups}
      selectedAccountId={selectedAccountId}
      onDataChanged={() => void loadData()}
    >
      <div className="mx-auto max-w-7xl space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-slate-100">
              Trade Log
            </h1>
            <p className="font-mono text-xs text-slate-400">
              {trades.length} {trades.length === 1 ? "execution" : "executions"}{" "}
              matching filters
            </p>
          </div>
          {loading && <Loader2 className="h-4 w-4 animate-spin text-sky-400" />}
        </div>

        <TradesPageClient
          trades={trades}
          accounts={accounts}
          setups={setups}
          initialFilters={{
            symbol,
            side,
            setupId,
            from,
            to,
            flaggedOnly,
            tag,
          }}
          onDataChanged={() => void loadData()}
        />
      </div>
    </AppShell>
  );
}

export default function TradesPage() {
  return (
    <React.Suspense fallback={null}>
      <TradesContent />
    </React.Suspense>
  );
}
