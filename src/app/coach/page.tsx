"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import type {
  Account,
  PlaybookSetup,
  TradeWithRelations,
} from "@/types/trading";
import { getTradeDateKey } from "@/lib/metrics";
import { isTauriRuntime, tauriClient } from "@/lib/tauri-client";
import { AppShell } from "@/components/layout/AppShell";
import {
  CoachPageClient,
  type CoachReviewItem,
} from "@/components/coach/CoachPageClient";

function CoachContent() {
  const searchParams = useSearchParams();
  const selectedAccountId = searchParams.get("accountId") || "all";

  const [accounts, setAccounts] = React.useState<Account[]>([]);
  const [setups, setSetups] = React.useState<PlaybookSetup[]>([]);
  const [reviews, setReviews] = React.useState<CoachReviewItem[]>([]);
  const [anchorDate, setAnchorDate] = React.useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [loaded, setLoaded] = React.useState(false);

  const loadData = React.useCallback(async () => {
    try {
      if (isTauriRuntime()) {
        const [accts, stps, trds, revs] = await Promise.all([
          tauriClient.listAccounts(),
          tauriClient.listPlaybooks(),
          tauriClient.listTrades({ accountId: selectedAccountId }),
          tauriClient.listCoachReviews(selectedAccountId),
        ]);
        setAccounts(accts);
        setSetups(stps);
        setReviews(revs);
        if (trds.length > 0) {
          setAnchorDate(getTradeDateKey(trds[0]));
        }
      } else {
        const qs =
          selectedAccountId !== "all"
            ? `?accountId=${encodeURIComponent(selectedAccountId)}`
            : "";
        const [accRes, stpRes, trdRes, cchRes] = await Promise.all([
          fetch("/api/accounts").then((r) => r.json()),
          fetch("/api/setups").then((r) => r.json()),
          fetch(`/api/trades${qs}`).then((r) => r.json()),
          fetch(`/api/coach${qs}`).then((r) => r.json()),
        ]);
        const trds: TradeWithRelations[] = trdRes.trades ?? [];
        setAccounts(accRes.accounts ?? []);
        setSetups(stpRes.setups ?? []);
        setReviews(cchRes.reviews ?? []);
        if (trds.length > 0) {
          setAnchorDate(getTradeDateKey(trds[0]));
        }
      }
    } finally {
      setLoaded(true);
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
      {!loaded ? (
        <div className="flex items-center justify-center py-20 text-xs text-slate-400">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-sky-400" />
          Loading AI Coach...
        </div>
      ) : (
        <CoachPageClient
          key={`${selectedAccountId}-${anchorDate}`}
          accounts={accounts}
          defaultAccountId={selectedAccountId}
          initialReviews={reviews}
          initialAnchorDate={anchorDate}
        />
      )}
    </AppShell>
  );
}

export default function CoachPage() {
  return (
    <React.Suspense fallback={null}>
      <CoachContent />
    </React.Suspense>
  );
}
