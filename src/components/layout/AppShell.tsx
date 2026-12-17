"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  BookOpen,
  BrainCircuit,
  CalendarDays,
  CandlestickChart,
  Download,
  LayoutDashboard,
  ListOrdered,
  Plus,
  Settings,
  Upload,
  Wallet,
} from "lucide-react";
import type { Account, PlaybookSetup } from "@/types/trading";
import {
  ensureUploadsRootCached,
  isTauriRuntime,
  navigateApp,
  tauriClient,
  toTauriHref,
} from "@/lib/tauri-client";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { TradeFormDialog } from "@/components/trades/TradeFormDialog";
import { SettingsDialog } from "@/components/layout/SettingsDialog";
import { AccountsDialog } from "@/components/layout/AccountsDialog";
import { cn } from "@/lib/utils";

interface AppShellProps {
  accounts: Account[];
  setups: PlaybookSetup[];
  selectedAccountId: string;
  onDataChanged?: () => void;
  children: React.ReactNode;
}

const NAV_ITEMS = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/trades", label: "Trades", icon: ListOrdered },
  { href: "/calendar", label: "Calendar", icon: CalendarDays },
  { href: "/playbooks", label: "Playbooks", icon: BookOpen },
  { href: "/coach", label: "Coach IA", icon: BrainCircuit },
  { href: "/import", label: "Import CSV", icon: Upload },
];

export function AppShell({
  accounts,
  setups,
  selectedAccountId,
  onDataChanged,
  children,
}: AppShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [logOpen, setLogOpen] = React.useState(false);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [accountsOpen, setAccountsOpen] = React.useState(false);
  const [backingUp, setBackingUp] = React.useState(false);
  const [backupNotice, setBackupNotice] = React.useState<string | null>(null);

  const inTauri = isTauriRuntime();

  React.useEffect(() => {
    if (inTauri) {
      void ensureUploadsRootCached();
    }
  }, [inTauri]);

  React.useEffect(() => {
    const handleOpenSettings = () => setSettingsOpen(true);
    window.addEventListener("open-settings", handleOpenSettings);
    return () => window.removeEventListener("open-settings", handleOpenSettings);
  }, []);

  const handleAccountChange = (nextAccountId: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (nextAccountId === "all") {
      params.delete("accountId");
    } else {
      params.set("accountId", nextAccountId);
    }
    const qs = params.toString();
    navigateApp(router, qs ? `${pathname}?${qs}` : pathname);
  };

  const handleTauriBackup = async () => {
    setBackingUp(true);
    setBackupNotice(null);
    try {
      const savedPath = await tauriClient.createBackupZip();
      setBackupNotice(`Backup saved: ${savedPath}`);
      setTimeout(() => setBackupNotice(null), 6000);
    } catch (err) {
      setBackupNotice(
        `Backup failed: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setBackingUp(false);
    }
  };

  return (
    <div className="flex min-h-screen bg-[#090b0f] text-slate-100">
      {/* Compact Sidebar */}
      <aside className="hidden w-56 shrink-0 flex-col border-r border-[#1e2633] bg-[#0b0e14] md:flex">
        <div className="flex h-14 items-center gap-2.5 border-b border-[#1e2633] px-4">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-sky-500/15 text-sky-400">
            <CandlestickChart className="h-4 w-4" />
          </div>
          <div className="leading-tight">
            <span className="block text-sm font-bold tracking-tight text-slate-100">
              TradeJournal
            </span>
            <span className="block font-mono text-[10px] text-slate-500">
              {inTauri ? "DESKTOP RUST" : "CAPTURE-FIRST"}
            </span>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active =
              item.href === "/"
                ? pathname === "/"
                : pathname.startsWith(item.href);
            const hrefWithAccount =
              selectedAccountId && selectedAccountId !== "all"
                ? `${item.href}?accountId=${selectedAccountId}`
                : item.href;

            return (
              <Link
                key={item.href}
                href={hrefWithAccount}
                onClick={(e) => {
                  if (isTauriRuntime()) {
                    e.preventDefault();
                    window.location.assign(toTauriHref(hrefWithAccount));
                  }
                }}
                className={cn(
                  "flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors",
                  active
                    ? "bg-[#151b24] text-sky-400"
                    : "text-slate-400 hover:bg-[#121720] hover:text-slate-100"
                )}
              >
                <Icon className="h-4 w-4" />
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="space-y-2 border-t border-[#1e2633] p-3">
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="flex w-full cursor-pointer items-center gap-2.5 rounded-md border border-[#1e2633] bg-[#090b0f] px-3 py-2 text-xs font-medium text-slate-300 transition-colors hover:border-sky-500/40 hover:text-white"
          >
            <Settings className="h-3.5 w-3.5 text-sky-400" />
            Settings &amp; API Key
          </button>

          <div className="rounded-md border border-[#1e2633] bg-[#090b0f] p-2.5">
            <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Local Storage
            </span>
            <span className="mt-0.5 block font-mono text-[11px] text-slate-400">
              {inTauri ? "AppData SQLite WAL" : "SQLite WAL · /uploads"}
            </span>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-[#1e2633] bg-[#0b0e14]/90 px-4 backdrop-blur-md sm:px-6">
          {/* Mobile nav */}
          <div className="flex items-center gap-2 md:hidden">
            <CandlestickChart className="h-4 w-4 text-sky-400" />
            <div className="flex items-center gap-1">
              {NAV_ITEMS.map((item) => {
                const active =
                  item.href === "/"
                    ? pathname === "/"
                    : pathname.startsWith(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={(e) => {
                      if (isTauriRuntime()) {
                        e.preventDefault();
                        window.location.assign(toTauriHref(item.href));
                      }
                    }}
                    className={cn(
                      "rounded px-2 py-1 text-xs font-medium",
                      active ? "bg-[#151b24] text-sky-400" : "text-slate-400"
                    )}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </div>
          </div>

          <div className="hidden items-center gap-2 md:flex">
            <span className="font-mono text-xs text-slate-500">ACCOUNT:</span>
            <Select
              value={selectedAccountId}
              onChange={(e) => handleAccountChange(e.target.value)}
              className="h-8 w-64 text-xs"
            >
              <option value="all">All Live Accounts (Excl. Sim)</option>
              {accounts.map((acc) => {
                const tag =
                  acc.accountType === "SIM"
                    ? " [SIM]"
                    : acc.accountType === "OPTIONS"
                    ? " [OPT]"
                    : acc.accountType === "STOCKS"
                    ? " [STK]"
                    : "";
                return (
                  <option key={acc.id} value={acc.id}>
                    {acc.name}
                    {tag}
                  </option>
                );
              })}
            </Select>
            <button
              type="button"
              onClick={() => setAccountsOpen(true)}
              className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-md border border-[#243042] bg-[#151b24] px-2.5 text-xs font-medium text-slate-200 transition-colors hover:border-sky-500/40 hover:bg-[#1c2430] hover:text-white"
              title="Add, edit, or delete trading accounts"
            >
              <Wallet className="h-3.5 w-3.5 text-sky-400" />
              <span>Manage</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-[#243042] bg-[#151b24] px-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-[#1c2430] hover:text-white md:hidden"
              title="Settings & API Key"
            >
              <Settings className="h-3.5 w-3.5 text-sky-400" />
            </button>

            {inTauri ? (
              <button
                type="button"
                disabled={backingUp}
                onClick={handleTauriBackup}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-[#243042] bg-[#151b24] px-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-[#1c2430] hover:text-white disabled:opacity-50"
                title="Create WAL-safe SQLite + uploads backup (.zip) in AppData"
              >
                <Download className="h-3.5 w-3.5 text-sky-400" />
                <span className="hidden sm:inline">
                  {backingUp ? "Backing up..." : "Backup ZIP"}
                </span>
              </button>
            ) : (
              <a
                href="/api/backup"
                download
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#243042] bg-[#151b24] px-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-[#1c2430] hover:text-white"
                title="Download WAL-safe SQLite + chart uploads (.zip)"
              >
                <Download className="h-3.5 w-3.5 text-sky-400" />
                <span className="hidden sm:inline">Backup ZIP</span>
              </a>
            )}
            <Button size="sm" onClick={() => setLogOpen(true)}>
              <Plus className="h-4 w-4" />
              Log Trade
            </Button>
          </div>
        </header>

        {backupNotice && (
          <div className="border-b border-emerald-500/30 bg-emerald-500/10 px-6 py-2 font-mono text-xs text-emerald-300">
            {backupNotice}
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6">{children}</main>
      </div>

      <TradeFormDialog
        open={logOpen}
        onOpenChange={setLogOpen}
        accounts={accounts}
        setups={setups}
        defaultAccountId={selectedAccountId}
        onSaved={() => {
          onDataChanged?.();
          window.dispatchEvent(new CustomEvent("journal-data-updated"));
          router.refresh();
        }}
      />

      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />

      <AccountsDialog
        open={accountsOpen}
        onOpenChange={setAccountsOpen}
        accounts={accounts}
        selectedAccountId={selectedAccountId}
        onAccountsChanged={(nextSelectedId) => {
          onDataChanged?.();
          window.dispatchEvent(new CustomEvent("journal-data-updated"));
          if (nextSelectedId) {
            handleAccountChange(nextSelectedId);
          } else {
            router.refresh();
          }
        }}
      />
    </div>
  );
}
