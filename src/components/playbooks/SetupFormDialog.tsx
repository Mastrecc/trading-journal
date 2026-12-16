"use client";

import * as React from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
import type { PlaybookSetup } from "@/types/trading";
import { parseSetupRules } from "@/lib/validations/setup";
import { isTauriRuntime, tauriClient } from "@/lib/tauri-client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogHeader } from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { cn } from "@/lib/utils";

const COLOR_PRESETS = [
  "#38bdf8",
  "#22c55e",
  "#f59e0b",
  "#a855f7",
  "#f43f5e",
  "#14b8a6",
  "#eab308",
  "#6366f1",
];

interface SetupFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialSetup?: PlaybookSetup | null;
  onSaved?: () => void;
}

function SetupFormBody({
  onOpenChange,
  initialSetup,
  onSaved,
}: Omit<SetupFormDialogProps, "open">) {
  const isEditing = Boolean(initialSetup);

  const [name, setName] = React.useState(() => initialSetup?.name ?? "");
  const [description, setDescription] = React.useState(
    () => initialSetup?.description ?? ""
  );
  const [color, setColor] = React.useState(
    () => initialSetup?.color ?? "#38bdf8"
  );
  const [targetR, setTargetR] = React.useState(() =>
    initialSetup?.targetR != null ? String(initialSetup.targetR) : ""
  );
  const [sessionWindow, setSessionWindow] = React.useState(
    () => initialSetup?.sessionWindow ?? ""
  );
  const [rules, setRules] = React.useState<string[]>(() =>
    parseSetupRules(initialSetup?.rules)
  );
  const [newRule, setNewRule] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const addRule = () => {
    const trimmed = newRule.trim();
    if (!trimmed) return;
    setRules((prev) => [...prev, trimmed]);
    setNewRule("");
  };

  const removeRule = (index: number) => {
    setRules((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!name.trim()) {
      setError("Setup name is required.");
      return;
    }

    const finalRules = newRule.trim()
      ? [...rules, newRule.trim()]
      : rules;

    setSubmitting(true);
    try {
      const payload = {
        name: name.trim(),
        description: description.trim() || null,
        color,
        targetR: targetR.trim() ? Number(targetR) : null,
        sessionWindow: sessionWindow.trim() || null,
        rules: finalRules,
      };

      if (isTauriRuntime()) {
        await tauriClient.upsertPlaybook({
          id: initialSetup?.id ?? null,
          ...payload,
        });
      } else {
        const url = isEditing
          ? `/api/setups/${initialSetup!.id}`
          : "/api/setups";
        const method = isEditing ? "PATCH" : "POST";

        const res = await fetch(url, {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "Failed to save playbook setup.");
        }
      }

      onOpenChange(false);
      onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <DialogHeader
        title={isEditing ? `Edit Setup · ${initialSetup?.name}` : "New Playbook Setup"}
        subtitle="Define entry rules, target R, and session window for consistent execution"
        onClose={() => onOpenChange(false)}
      />

      <form
        onSubmit={handleSubmit}
        className="flex flex-col space-y-4 overflow-y-auto px-5 py-4"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Setup Name *
            </label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. ORB Breakout, VWAP Reclaim"
              autoFocus
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Target R
            </label>
            <Input
              type="number"
              step="0.1"
              min="0.1"
              value={targetR}
              onChange={(e) => setTargetR(e.target.value)}
              placeholder="2.0"
              className="font-mono"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Session Window
            </label>
            <Input
              value={sessionWindow}
              onChange={(e) => setSessionWindow(e.target.value)}
              placeholder="09:35–11:00 ET"
              className="font-mono text-xs"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Accent Color
            </label>
            <div className="flex items-center gap-2 pt-1.5">
              {COLOR_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setColor(preset)}
                  className={cn(
                    "h-6 w-6 cursor-pointer rounded-full border-2 transition-transform",
                    color === preset
                      ? "scale-110 border-white"
                      : "border-transparent opacity-75 hover:opacity-100"
                  )}
                  style={{ backgroundColor: preset }}
                  aria-label={`Select color ${preset}`}
                />
              ))}
            </div>
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-slate-400">
            Description
          </label>
          <Textarea
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="High-level thesis and market context for this setup"
          />
        </div>

        {/* Checklist Rules Editor */}
        <div className="space-y-2">
          <label className="block text-xs font-medium text-slate-400">
            Execution Checklist Rules ({rules.length})
          </label>
          <div className="flex gap-2">
            <Input
              value={newRule}
              onChange={(e) => setNewRule(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addRule();
                }
              }}
              placeholder="Add a rule (e.g. Relative volume > 1.5x, hard stop below VWAP)..."
            />
            <Button type="button" variant="secondary" onClick={addRule}>
              <Plus className="h-4 w-4" />
              Add
            </Button>
          </div>

          {rules.length > 0 && (
            <ul className="space-y-1.5 rounded-lg border border-[#1e2633] bg-[#090b0f] p-2.5">
              {rules.map((rule, idx) => (
                <li
                  key={`${rule}-${idx}`}
                  className="flex items-center justify-between gap-2 rounded bg-[#0f131a] px-2.5 py-1.5 text-xs text-slate-200"
                >
                  <span className="flex items-center gap-2">
                    <span className="font-mono text-[10px] text-slate-500">
                      {idx + 1}.
                    </span>
                    <span>{rule}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => removeRule(idx)}
                    className="cursor-pointer rounded p-1 text-slate-400 hover:bg-rose-500/15 hover:text-rose-400"
                    title="Remove rule"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {error && (
          <p className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
            {error}
          </p>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-[#1e2633] pt-3">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
            {isEditing ? "Save Setup" : "Create Setup"}
          </Button>
        </div>
      </form>
    </>
  );
}

export function SetupFormDialog({
  open,
  onOpenChange,
  initialSetup,
  onSaved,
}: SetupFormDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} maxWidthClass="max-w-2xl">
      {open && (
        <SetupFormBody
          key={initialSetup?.id ?? "new"}
          onOpenChange={onOpenChange}
          initialSetup={initialSetup}
          onSaved={onSaved}
        />
      )}
    </Dialog>
  );
}
