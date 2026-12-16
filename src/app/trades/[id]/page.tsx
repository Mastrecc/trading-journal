import { notFound } from "next/navigation";
import { Suspense } from "react";
import { getJournalContext, getTradeById } from "@/lib/queries";
import { AppShell } from "@/components/layout/AppShell";
import { TradeDetailClient } from "@/components/trades/TradeDetailClient";

export const dynamic = "force-dynamic";

interface TradeDetailPageProps {
  params: Promise<{ id: string }>;
}

export default async function TradeDetailPage({
  params,
}: TradeDetailPageProps) {
  const { id } = await params;
  const [{ accounts, setups }, trade] = await Promise.all([
    getJournalContext(),
    getTradeById(id),
  ]);

  if (!trade) {
    notFound();
  }

  return (
    <Suspense fallback={null}>
      <AppShell
        accounts={accounts}
        setups={setups}
        selectedAccountId={trade.accountId}
      >
        <TradeDetailClient
          trade={trade}
          accounts={accounts}
          setups={setups}
        />
      </AppShell>
    </Suspense>
  );
}
