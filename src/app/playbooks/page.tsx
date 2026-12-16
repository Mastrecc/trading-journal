"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import type {
  Account,
  PlaybookSetup,
  SetupPerformanceRow,
  TradeWithRelations,
} from "@/types/trading";
import { computeSetupBreakdown } from "@/lib/metrics";
import { isTauriRuntime, tauriClient } from "@/lib/tauri-client";
import { AppShell } from "@/components/layout/AppShell";
import { PlaybooksPageClient } from "@/components/playbooks/PlaybooksPageClient";

function PlaybooksContent() {
  const searchParams = useSearchParams();
  const selectedAccountId = searchParams.get("accountId") || "all";

  const [accounts, setAccounts] = React.useState<Account[]>([]);
  const [setups, setSetups] = React.useState<PlaybookSetup[]>([]);
  const [rows, setRows] = React.useState<SetupPerformanceRow[]>([]);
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
        setRows(dash.setupBreakdown);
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
        const stps: PlaybookSetup[] = stpRes.setups ?? [];
        const trades: TradeWithRelations[] = trdRes.trades ?? [];
        setAccounts(accRes.accounts ?? []);
        setSetups(stps);
        setRows(computeSetupBreakdown(stps, trades));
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
      {loading && rows.length === 0 ? (
        <div className="flex items-center justify-center py-20 text-xs text-slate-400">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-sky-400" />
          Loading playbooks...
        </div>
      ) : (
        <PlaybooksPageClient
          rows={rows}
          setups={setups}
          selectedAccountId={selectedAccountId}
          onDataChanged={() => void loadData()}
        />
      )}
    </AppShell>
  );
}

export default function PlaybooksPage() {
  return (
    <React.Suspense fallback={null}>
      <PlaybooksContent />
    </React.Suspense>
  );
}
