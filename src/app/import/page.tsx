"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import type { Account, PlaybookSetup } from "@/types/trading";
import { isTauriRuntime, tauriClient } from "@/lib/tauri-client";
import { AppShell } from "@/components/layout/AppShell";
import { ImportPageClient } from "@/components/import/ImportPageClient";

function ImportContent() {
  const searchParams = useSearchParams();
  const selectedAccountId = searchParams.get("accountId") || "all";

  const [accounts, setAccounts] = React.useState<Account[]>([]);
  const [setups, setSetups] = React.useState<PlaybookSetup[]>([]);
  const [loaded, setLoaded] = React.useState(false);

  const loadData = React.useCallback(async () => {
    try {
      if (isTauriRuntime()) {
        const [accts, stps] = await Promise.all([
          tauriClient.listAccounts(),
          tauriClient.listPlaybooks(),
        ]);
        setAccounts(accts);
        setSetups(stps);
      } else {
        const [accRes, stpRes] = await Promise.all([
          fetch("/api/accounts").then((r) => r.json()),
          fetch("/api/setups").then((r) => r.json()),
        ]);
        setAccounts(accRes.accounts ?? []);
        setSetups(stpRes.setups ?? []);
      }
    } finally {
      setLoaded(true);
    }
  }, []);

  React.useEffect(() => {
    void loadData();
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
          Loading importer...
        </div>
      ) : (
        <ImportPageClient
          key={`${selectedAccountId}:${accounts.length}`}
          accounts={accounts}
          defaultAccountId={selectedAccountId}
        />
      )}
    </AppShell>
  );
}

export default function ImportPage() {
  return (
    <React.Suspense fallback={null}>
      <ImportContent />
    </React.Suspense>
  );
}
