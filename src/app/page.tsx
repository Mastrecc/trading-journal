"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowRight, Loader2 } from "lucide-react";
import type {
  Account,
  PlaybookSetup,
  TradeWithRelations,
  DashboardMetrics,
  EquityCurvePoint,
  DailyPnlSummary,
} from "@/types/trading";
import {
  buildDailyPnlMap,
  buildEquityCurve,
  computeDashboardMetrics,
} from "@/lib/metrics";
import {
  computeDisciplinePulse,
  type DisciplinePulseSummary,
} from "@/lib/discipline";
import { isTauriRuntime, tauriClient } from "@/lib/tauri-client";
import { AppShell } from "@/components/layout/AppShell";
import { KpiStrip } from "@/components/dashboard/KpiStrip";
import { DisciplinePulseCard } from "@/components/dashboard/DisciplinePulseCard";
import { EquityCurveChart } from "@/components/dashboard/EquityCurveChart";
import { PnlCalendar } from "@/components/dashboard/PnlCalendar";
import { TradeTable } from "@/components/trades/TradeTable";

function DashboardContent() {
  const searchParams = useSearchParams();
  const selectedAccountId = searchParams.get("accountId") || "all";

  const [accounts, setAccounts] = React.useState<Account[]>([]);
  const [setups, setSetups] = React.useState<PlaybookSetup[]>([]);
  const [metrics, setMetrics] = React.useState<DashboardMetrics>(() =>
    computeDashboardMetrics([], 25000)
  );
  const [pulse, setPulse] = React.useState<DisciplinePulseSummary>(() =>
    computeDisciplinePulse([])
  );
  const [equityCurve, setEquityCurve] = React.useState<EquityCurvePoint[]>([]);
  const [dailyMap, setDailyMap] = React.useState<
    Record<string, DailyPnlSummary>
  >({});
  const [recentTrades, setRecentTrades] = React.useState<TradeWithRelations[]>(
    []
  );
  const [initialBalance, setInitialBalance] = React.useState(25000);
  const [loading, setLoading] = React.useState(true);

  const loadData = React.useCallback(async () => {
    try {
      if (isTauriRuntime()) {
        const [accts, stps, dash] = await Promise.all([
          tauriClient.listAccounts(),
          tauriClient.listPlaybooks(),
          tauriClient.getDashboardData(selectedAccountId),
        ]);
        const initBal =
          selectedAccountId === "all"
            ? accts.reduce((s, a) => s + a.initialBalance, 0)
            : accts.find((a) => a.id === selectedAccountId)?.initialBalance ??
              10000;
        setAccounts(accts);
        setSetups(stps);
        setInitialBalance(initBal);
        setMetrics(dash.metrics);
        setPulse(dash.disciplinePulse);
        setEquityCurve(dash.equityCurve);
        setDailyMap(dash.dailyMap);
        setRecentTrades(dash.recentTrades);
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
        const accts: Account[] = accRes.accounts ?? [];
        const stps: PlaybookSetup[] = stpRes.setups ?? [];
        const trades: TradeWithRelations[] = trdRes.trades ?? [];
        const initBal =
          selectedAccountId === "all"
            ? accts.reduce((s, a) => s + a.initialBalance, 0)
            : accts.find((a) => a.id === selectedAccountId)?.initialBalance ??
              10000;
        setAccounts(accts);
        setSetups(stps);
        setInitialBalance(initBal);
        setMetrics(computeDashboardMetrics(trades, initBal));
        setPulse(computeDisciplinePulse(trades));
        setEquityCurve(buildEquityCurve(trades, initBal));
        setDailyMap(buildDailyPnlMap(trades));
        setRecentTrades(trades.slice(0, 8));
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
      <div className="mx-auto max-w-7xl space-y-5">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-slate-100">
              Performance Overview
            </h1>
            <p className="text-xs text-slate-400">
              Real-time metrics calculated from net P&amp;L (gross − fees)
            </p>
          </div>
          {loading && <Loader2 className="h-4 w-4 animate-spin text-sky-400" />}
        </div>

        <KpiStrip metrics={metrics} />

        <DisciplinePulseCard
          pulse={pulse}
          selectedAccountId={selectedAccountId}
        />

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <EquityCurveChart
              data={equityCurve}
              initialBalance={initialBalance}
            />
          </div>
          <div className="lg:col-span-5">
            <PnlCalendar dailyMap={dailyMap} />
          </div>
        </div>

        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Recent Executions
            </h2>
            <Link
              href={
                selectedAccountId !== "all"
                  ? `/trades?accountId=${selectedAccountId}`
                  : "/trades"
              }
              className="inline-flex items-center gap-1 text-xs font-medium text-sky-400 hover:text-sky-300"
            >
              View all trades
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <TradeTable trades={recentTrades} compact />
        </div>
      </div>
    </AppShell>
  );
}

export default function DashboardPage() {
  return (
    <React.Suspense fallback={null}>
      <DashboardContent />
    </React.Suspense>
  );
}
