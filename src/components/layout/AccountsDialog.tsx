"use client";

import * as React from "react";
import { Loader2, Pencil, Plus, Trash2, Wallet } from "lucide-react";
import type { Account } from "@/types/trading";
import { isTauriRuntime, tauriClient } from "@/lib/tauri-client";
import { formatCurrency } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogHeader } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";

export type AccountTypeValue = "OPTIONS" | "STOCKS" | "SIM" | "GENERAL";

const ACCOUNT_TYPE_OPTIONS: {
  value: AccountTypeValue;
  label: string;
  badge: string;
}[] = [
  { value: "OPTIONS", label: "Live · Options", badge: "OPTIONS" },
  { value: "STOCKS", label: "Live · Stocks", badge: "STOCKS" },
  { value: "GENERAL", label: "Live · General / Multi", badge: "LIVE" },
  {
    value: "SIM",
    label: "Simulated / Paper (Isolated P&L)",
    badge: "SIM",
  },
];

const BROKER_OPTIONS = [
  "thinkorswim",
  "Interactive Brokers (IBKR)",
  "Tastytrade",
  "Webull",
  "Paper / Sim",
  "Other",
];

interface AccountsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accounts: Account[];
  selectedAccountId: string;
  onAccountsChanged: (nextSelectedAccountId?: string) => void;
}

function getAccountTypeBadgeClass(type?: string | null): string {
  switch (type) {
    case "SIM":
      return "border-amber-500/40 bg-amber-500/15 text-amber-300";
    case "OPTIONS":
      return "border-sky-500/40 bg-sky-500/15 text-sky-300";
    case "STOCKS":
      return "border-emerald-500/40 bg-emerald-500/15 text-emerald-300";
    default:
      return "border-slate-600/50 bg-slate-800/70 text-slate-300";
  }
}

function getAccountTypeLabel(type?: string | null): string {
  switch (type) {
    case "SIM":
      return "SIM / PAPER";
    case "OPTIONS":
      return "OPTIONS";
    case "STOCKS":
      return "STOCKS";
    default:
      return "LIVE";
  }
}

export function AccountsDialog({
  open,
  onOpenChange,
  accounts,
  selectedAccountId,
  onAccountsChanged,
}: AccountsDialogProps) {
  const inTauri = isTauriRuntime();
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [name, setName] = React.useState("");
  const [broker, setBroker] = React.useState("thinkorswim");
  const [accountType, setAccountType] =
    React.useState<AccountTypeValue>("OPTIONS");
  const [initialBalance, setInitialBalance] = React.useState("10000");
  const [saving, setSaving] = React.useState(false);
  const [deletingId, setDeletingId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const resetForm = () => {
    setEditingId(null);
    setName("");
    setBroker("thinkorswim");
    setAccountType("OPTIONS");
    setInitialBalance("10000");
    setError(null);
  };

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen) {
      resetForm();
    }
    onOpenChange(nextOpen);
  };

  const startEdit = (acc: Account) => {
    setEditingId(acc.id);
    setName(acc.name);
    setBroker(acc.broker || "thinkorswim");
    const t = (acc.accountType || "GENERAL") as AccountTypeValue;
    setAccountType(
      t === "OPTIONS" || t === "STOCKS" || t === "SIM" ? t : "GENERAL"
    );
    setInitialBalance(String(acc.initialBalance ?? 10000));
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("Account name is required.");
      return;
    }

    setSaving(true);
    setError(null);
    const parsedBalance = Math.max(0, Number(initialBalance) || 0);

    try {
      if (editingId) {
        if (inTauri) {
          await tauriClient.updateAccount({
            id: editingId,
            name: trimmedName,
            broker,
            accountType,
            initialBalance: parsedBalance,
          });
        } else {
          const res = await fetch(`/api/accounts/${editingId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: trimmedName,
              broker,
              accountType,
              initialBalance: parsedBalance,
            }),
          });
          if (!res.ok) {
            const j = await res.json().catch(() => ({}));
            throw new Error(j.error || "Failed to update account.");
          }
        }
        resetForm();
        onAccountsChanged();
      } else {
        let createdId: string | undefined;
        if (inTauri) {
          const created = await tauriClient.createAccount({
            name: trimmedName,
            broker,
            accountType,
            initialBalance: parsedBalance,
          });
          createdId = created.id;
        } else {
          const res = await fetch("/api/accounts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: trimmedName,
              broker,
              accountType,
              initialBalance: parsedBalance,
            }),
          });
          if (!res.ok) {
            const j = await res.json().catch(() => ({}));
            throw new Error(j.error || "Failed to create account.");
          }
          const created = await res.json();
          createdId = created?.account?.id ?? created?.id;
        }
        resetForm();
        onAccountsChanged(createdId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (acc: Account) => {
    if (accounts.length <= 1) {
      setError("You must keep at least one account.");
      return;
    }
    const confirmed = window.confirm(
      `Delete account "${acc.name}"? All trades linked to this account will also be deleted.`
    );
    if (!confirmed) return;

    setDeletingId(acc.id);
    setError(null);
    try {
      if (inTauri) {
        await tauriClient.deleteAccount(acc.id);
      } else {
        const res = await fetch(`/api/accounts/${acc.id}`, {
          method: "DELETE",
        });
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          throw new Error(j.error || "Failed to delete account.");
        }
      }
      if (editingId === acc.id) resetForm();
      onAccountsChanged(selectedAccountId === acc.id ? "all" : undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleClose} maxWidthClass="max-w-xl">
      <DialogHeader
        title="Manage Trading Accounts"
        subtitle="Keep Options, Stocks, and Simulated (Paper) P&L cleanly separated"
        onClose={() => handleClose(false)}
      />

      <div className="space-y-5 p-5">
        {/* Existing Accounts List */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Your Accounts ({accounts.length})
            </span>
            <span className="text-[11px] text-slate-500">
              SIM accounts are excluded from &ldquo;All Live Accounts&rdquo; P&amp;L
            </span>
          </div>

          <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
            {accounts.map((acc) => {
              const isSelected = selectedAccountId === acc.id;
              return (
                <div
                  key={acc.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-[#1e2633] bg-[#090b0f] px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Wallet className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                      <span className="truncate text-sm font-medium text-slate-100">
                        {acc.name}
                      </span>
                      <Badge
                        variant="neutral"
                        className={getAccountTypeBadgeClass(acc.accountType)}
                      >
                        {getAccountTypeLabel(acc.accountType)}
                      </Badge>
                      {isSelected && (
                        <span className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-400">
                          Active
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                      {acc.broker} · Start:{" "}
                      {formatCurrency(acc.initialBalance ?? 0)}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => startEdit(acc)}
                      className="cursor-pointer rounded p-1.5 text-slate-400 hover:bg-[#1e2633] hover:text-slate-100"
                      title="Edit account"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={accounts.length <= 1 || deletingId === acc.id}
                      onClick={() => handleDelete(acc)}
                      className="cursor-pointer rounded p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-400 disabled:cursor-not-allowed disabled:opacity-40"
                      title={
                        accounts.length <= 1
                          ? "Cannot delete last account"
                          : "Delete account"
                      }
                    >
                      {deletingId === acc.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Create / Edit Form */}
        <form
          onSubmit={handleSubmit}
          className="space-y-3 rounded-lg border border-[#1e2633] bg-[#0b0e14] p-4"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-200">
              {editingId ? "Edit Account" : "Add New Account"}
            </span>
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="cursor-pointer text-[11px] text-sky-400 hover:underline"
              >
                Cancel edit
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-400">
                Account Name *
              </label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Options SPY, Stocks Swing, Paper Sim"
                className="text-xs"
                required
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-400">
                Account Type
              </label>
              <Select
                value={accountType}
                onChange={(e) =>
                  setAccountType(e.target.value as AccountTypeValue)
                }
                className="text-xs"
              >
                {ACCOUNT_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-400">
                Broker
              </label>
              <Select
                value={
                  BROKER_OPTIONS.includes(broker) ? broker : "Other"
                }
                onChange={(e) => setBroker(e.target.value)}
                className="text-xs"
              >
                {BROKER_OPTIONS.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </Select>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-400">
                Initial Balance ($)
              </label>
              <Input
                type="number"
                min="0"
                step="any"
                value={initialBalance}
                onChange={(e) => setInitialBalance(e.target.value)}
                className="font-mono text-xs"
              />
            </div>
          </div>

          {error && (
            <p className="rounded border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              {editingId ? "Save Changes" : "Create Account"}
            </Button>
          </div>
        </form>
      </div>
    </Dialog>
  );
}
