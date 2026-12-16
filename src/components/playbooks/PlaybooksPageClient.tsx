"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CheckSquare,
  Clock,
  ExternalLink,
  Pencil,
  Plus,
  Target,
  Trash2,
} from "lucide-react";
import type { PlaybookSetup, SetupPerformanceRow } from "@/types/trading";
import {
  formatCurrency,
  formatPercent,
  formatRMultiple,
} from "@/lib/format";
import { isTauriRuntime, tauriClient } from "@/lib/tauri-client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { SetupFormDialog } from "@/components/playbooks/SetupFormDialog";
import { cn } from "@/lib/utils";

interface PlaybooksPageClientProps {
  rows: SetupPerformanceRow[];
  setups: PlaybookSetup[];
  selectedAccountId: string;
  onDataChanged?: () => void;
}

export function PlaybooksPageClient({
  rows,
  setups,
  selectedAccountId,
  onDataChanged,
}: PlaybooksPageClientProps) {
  const router = useRouter();
  const [createOpen, setCreateOpen] = React.useState(false);
  const [editingSetup, setEditingSetup] = React.useState<PlaybookSetup | null>(
    null
  );

  const setupById = React.useMemo(
    () => new Map(setups.map((s) => [s.id, s])),
    [setups]
  );

  const handleDelete = async (setup: PlaybookSetup) => {
    const confirmed = window.confirm(
      `Delete playbook setup "${setup.name}"? Existing trades will be kept as Unassigned.`
    );
    if (!confirmed) return;

    if (isTauriRuntime()) {
      await tauriClient.deletePlaybook(setup.id);
      onDataChanged?.();
      return;
    }

    const res = await fetch(`/api/setups/${setup.id}`, {
      method: "DELETE",
    });
    if (res.ok) {
      router.refresh();
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-slate-100">
            Playbooks &amp; Setup Edge
          </h1>
          <p className="text-xs text-slate-400">
            Track expectancy, win rate, and R-multiple per setup alongside your
            execution checklists
          </p>
        </div>

        <Button size="sm" onClick={() => setCreateOpen(true)}>
          <Plus className="h-4 w-4" />
          New Setup
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {rows.map((row) => {
          const setupObj = row.setupId ? setupById.get(row.setupId) : null;
          const m = row.metrics;
          const tradesHref = row.setupId
            ? selectedAccountId !== "all"
              ? `/trades?accountId=${selectedAccountId}&setupId=${row.setupId}`
              : `/trades?setupId=${row.setupId}`
            : selectedAccountId !== "all"
            ? `/trades?accountId=${selectedAccountId}`
            : "/trades";

          return (
            <Card key={row.setupId ?? "unassigned"} className="flex flex-col">
              <CardHeader className="gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className="h-3 w-3 shrink-0 rounded-full"
                    style={{ backgroundColor: row.color }}
                  />
                  <div className="min-w-0">
                    <h2 className="truncate text-sm font-semibold text-slate-100">
                      {row.name}
                    </h2>
                    {row.description && (
                      <p className="truncate text-xs text-slate-400">
                        {row.description}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <Link
                    href={tradesHref}
                    className="rounded p-1.5 text-slate-400 hover:bg-[#1e2633] hover:text-sky-400"
                    title="Filter trades by this setup"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Link>
                  {setupObj && (
                    <>
                      <button
                        type="button"
                        onClick={() => setEditingSetup(setupObj)}
                        className="cursor-pointer rounded p-1.5 text-slate-400 hover:bg-[#1e2633] hover:text-slate-100"
                        title="Edit setup"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(setupObj)}
                        className="cursor-pointer rounded p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-400"
                        title="Delete setup"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </CardHeader>

              <CardContent className="flex flex-1 flex-col space-y-4">
                {/* Metadata badges */}
                {(row.targetR != null || row.sessionWindow) && (
                  <div className="flex flex-wrap items-center gap-2">
                    {row.targetR != null && (
                      <Badge variant="accent" className="gap-1">
                        <Target className="h-3 w-3" />
                        Target {row.targetR.toFixed(1)}R
                      </Badge>
                    )}
                    {row.sessionWindow && (
                      <Badge variant="neutral" className="gap-1">
                        <Clock className="h-3 w-3" />
                        {row.sessionWindow}
                      </Badge>
                    )}
                  </div>
                )}

                {/* Setup KPIs */}
                <div className="grid grid-cols-4 gap-2 rounded-lg border border-[#1e2633] bg-[#090b0f] p-3">
                  <div>
                    <span className="block text-[10px] uppercase tracking-wider text-slate-500">
                      Net P&amp;L
                    </span>
                    <span
                      className={cn(
                        "mt-0.5 block font-mono text-sm font-bold tabular-nums",
                        m.netPnl > 0
                          ? "text-emerald-400"
                          : m.netPnl < 0
                          ? "text-rose-400"
                          : "text-slate-300"
                      )}
                    >
                      {formatCurrency(m.netPnl, { showSign: true })}
                    </span>
                  </div>

                  <div>
                    <span className="block text-[10px] uppercase tracking-wider text-slate-500">
                      Win Rate
                    </span>
                    <span className="mt-0.5 block font-mono text-sm font-semibold tabular-nums text-slate-100">
                      {m.tradeCount > 0 ? formatPercent(m.winRate) : "—"}
                    </span>
                    <span className="font-mono text-[10px] text-slate-500">
                      {m.tradeCount} trades
                    </span>
                  </div>

                  <div>
                    <span className="block text-[10px] uppercase tracking-wider text-slate-500">
                      Expectancy
                    </span>
                    <span
                      className={cn(
                        "mt-0.5 block font-mono text-sm font-semibold tabular-nums",
                        m.expectancy > 0
                          ? "text-emerald-400"
                          : m.expectancy < 0
                          ? "text-rose-400"
                          : "text-slate-400"
                      )}
                    >
                      {m.tradeCount > 0
                        ? formatCurrency(m.expectancy, { showSign: true })
                        : "—"}
                    </span>
                  </div>

                  <div>
                    <span className="block text-[10px] uppercase tracking-wider text-slate-500">
                      Avg R
                    </span>
                    <span
                      className={cn(
                        "mt-0.5 block font-mono text-sm font-semibold tabular-nums",
                        m.avgR != null && m.avgR > 0
                          ? "text-emerald-400"
                          : m.avgR != null && m.avgR < 0
                          ? "text-rose-400"
                          : "text-slate-400"
                      )}
                    >
                      {formatRMultiple(m.avgR)}
                    </span>
                  </div>
                </div>

                {/* Checklist Rules */}
                {row.rules.length > 0 ? (
                  <div className="space-y-1.5">
                    <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      <CheckSquare className="h-3.5 w-3.5 text-sky-400" />
                      Execution Checklist
                    </span>
                    <ul className="space-y-1">
                      {row.rules.map((rule, idx) => (
                        <li
                          key={`${rule}-${idx}`}
                          className="flex items-start gap-2 text-xs text-slate-300"
                        >
                          <span className="mt-0.5 font-mono text-[10px] text-sky-400">
                            ▸
                          </span>
                          <span>{rule}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  row.setupId && (
                    <p className="text-xs text-slate-500">
                      No checklist rules defined yet. Click edit to add entry
                      criteria.
                    </p>
                  )
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      <SetupFormDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onSaved={() => {
          onDataChanged?.();
          router.refresh();
        }}
      />

      <SetupFormDialog
        open={Boolean(editingSetup)}
        onOpenChange={(open) => {
          if (!open) setEditingSetup(null);
        }}
        initialSetup={editingSetup}
        onSaved={() => {
          onDataChanged?.();
          router.refresh();
        }}
      />
    </div>
  );
}
