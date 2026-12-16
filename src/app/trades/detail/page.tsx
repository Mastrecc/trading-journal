"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import type {
  Account,
  PlaybookSetup,
  TradeWithRelations,
} from "@/types/trading";
import { isTauriRuntime, tauriClient } from "@/lib/tauri-client";
import { AppShell } from "@/components/layout/AppShell";
import { TradeDetailClient } from "@/components/trades/TradeDetailClient";

function fetchTradeDetailBundle(tradeId: string): Promise<{
  accounts: Account[];
  setups: PlaybookSetup[];
  trade: TradeWithRelations | null;
}> {
  if (isTauriRuntime()) {
    return Promise.all([
      tauriClient.listAccounts(),
      tauriClient.listPlaybooks(),
      tauriClient.getTradeDetail(tradeId),
    ]).then(([accounts, setups, trade]) => ({ accounts, setups, trade }));
  }

  return Promise.all([
    fetch("/api/accounts").then((r) => r.json()),
    fetch("/api/setups").then((r) => r.json()),
    fetch(`/api/trades/${encodeURIComponent(tradeId)}`),
  ]).then(async ([accRes, stpRes, trdRes]) => {
    const accounts: Account[] = accRes.accounts ?? [];
    const setups: PlaybookSetup[] = stpRes.setups ?? [];
    if (!trdRes.ok) {
      return { accounts, setups, trade: null };
    }
    const trdJson = await trdRes.json();
    return { accounts, setups, trade: trdJson.trade ?? null };
  });
}

function TradeDetailByQuery() {
  const searchParams = useSearchParams();
  const tradeId = searchParams.get("id") || "";

  const [accounts, setAccounts] = React.useState<Account[]>([]);
  const [setups, setSetups] = React.useState<PlaybookSetup[]>([]);
  const [trade, setTrade] = React.useState<TradeWithRelations | null>(null);
  const [loading, setLoading] = React.useState(Boolean(tradeId));
  const [refreshTick, setRefreshTick] = React.useState(0);

  const triggerRefresh = React.useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  React.useEffect(() => {
    if (!tradeId) return;
    let cancelled = false;
    fetchTradeDetailBundle(tradeId)
      .then((res) => {
        if (cancelled) return;
        setAccounts(res.accounts);
        setSetups(res.setups);
        setTrade(res.trade);
      })
      .catch(() => {
        if (!cancelled) setTrade(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    const handler = () => triggerRefresh();
    window.addEventListener("journal-data-updated", handler);
    return () => {
      cancelled = true;
      window.removeEventListener("journal-data-updated", handler);
    };
  }, [tradeId, refreshTick, triggerRefresh]);

  const effectiveNotFound = !tradeId || (!loading && !trade);

  return (
    <AppShell
      accounts={accounts}
      setups={setups}
      selectedAccountId={trade?.accountId ?? "all"}
      onDataChanged={triggerRefresh}
    >
      {tradeId && loading ? (
        <div className="flex items-center justify-center py-20 text-xs text-slate-400">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-sky-400" />
          Loading trade...
        </div>
      ) : effectiveNotFound || !trade ? (
        <div className="mx-auto max-w-xl rounded-lg border border-[#1e2633] bg-[#0f131a] p-6 text-center">
          <p className="text-sm font-medium text-slate-200">Trade not found</p>
          <Link
            href="/trades"
            className="mt-3 inline-block text-xs text-sky-400 underline"
          >
            Back to Trade Log
          </Link>
        </div>
      ) : (
        <TradeDetailClient
          trade={trade}
          accounts={accounts}
          setups={setups}
          onDataChanged={triggerRefresh}
        />
      )}
    </AppShell>
  );
}

export default function TradeDetailQueryPage() {
  return (
    <React.Suspense fallback={null}>
      <TradeDetailByQuery />
    </React.Suspense>
  );
}
