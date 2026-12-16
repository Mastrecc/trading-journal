"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import type {
  Account,
  DailyPnlSummary,
  PlaybookSetup,
  TradeWithRelations,
} from "@/types/trading";
import { buildDailyPnlMap } from "@/lib/metrics";
import { isTauriRuntime, tauriClient } from "@/lib/tauri-client";
import { AppShell } from "@/components/layout/AppShell";
import { PnlCalendar } from "@/components/dashboard/PnlCalendar";

function CalendarContent() {
  const searchParams = useSearchParams();
  const selectedAccountId = searchParams.get("accountId") || "all";

  const [accounts, setAccounts] = React.useState<Account[]>([]);
  const [setups, setSetups] = React.useState<PlaybookSetup[]>([]);
  const [dailyMap, setDailyMap] = React.useState<
    Record<string, DailyPnlSummary>
  >({});
  const [loading, setLoading] = React.useState(true);

  const loadData = React.useCallback(async () => {
    try {
      if (isTauriRuntime()) {
        const [accts, stps, dash] = await Promise.all([
          tauriClient.listAccounts(),
          tauriClient.listPlaybooks(),
          tauriClient.getDashboardData(selectedAccountId),
        ]);
        setAccounts(accts);
        setSetups(stps);
        setDailyMap(dash.dailyMap);
      } else {
        const qs =
          selectedAccountId !== "all"
            ? `?accountId=${encodeURIComponent(selectedAccountId)}`
            : "";
        const [accRes, stpRes, trdRes] = await Promise.all([
          fetch("/api/accounts").then((r) => r.json()),
          fetch("/api/setups").then((r) => r.json()),
          fetch(`/api/trades${qs}`).then((r) => r.json()),
        ]);
        const trades: TradeWithRelations[] = trdRes.trades ?? [];
        setAccounts(accRes.accounts ?? []);
        setSetups(stpRes.setups ?? []);
        setDailyMap(buildDailyPnlMap(trades));
      }
    } finally {
      setLoading(false);
    }
  }, [selectedAccountId]);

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
      <div className="mx-auto max-w-6xl space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-slate-100">
              P&amp;L Calendar
            </h1>
            <p className="text-xs text-slate-400">
              Click any active trading day or weekly summary to filter executions
            </p>
          </div>
          {loading && <Loader2 className="h-4 w-4 animate-spin text-sky-400" />}
        </div>
        <PnlCalendar dailyMap={dailyMap} expanded />
      </div>
    </AppShell>
  );
}

export default function CalendarPage() {
  return (
    <React.Suspense fallback={null}>
      <CalendarContent />
    </React.Suspense>
  );
}
