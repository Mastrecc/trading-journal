"use client";

import * as React from "react";
import {
  CheckCircle2,
  Download,
  KeyRound,
  Loader2,
  RefreshCw,
  Shield,
} from "lucide-react";
import {
  isTauriRuntime,
  tauriClient,
  type AiProviderId,
  type AppConfigPublic,
  type UpdateCheckResult,
} from "@/lib/tauri-client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogHeader } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const PROVIDER_OPTIONS: { value: AiProviderId; label: string }[] = [
  { value: "gemini", label: "Google Gemini" },
  { value: "openai", label: "OpenAI (GPT)" },
  { value: "anthropic", label: "Anthropic (Claude)" },
  {
    value: "openai_compatible",
    label: "OpenAI-Compatible (OpenRouter / Groq / DeepSeek / Ollama)",
  },
];

const MODEL_PRESETS: Record<AiProviderId, { value: string; label: string }[]> = {
  gemini: [
    { value: "gemini-3.7-flash", label: "Gemini 3.7 Flash (Recommended)" },
    { value: "gemini-3.6-flash", label: "Gemini 3.6 Flash" },
    { value: "gemini-3.5-flash", label: "Gemini 3.5 Flash" },
    { value: "gemini-3.1-flash-lite", label: "Gemini 3.1 Flash Lite" },
    { value: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
  ],
  openai: [
    { value: "gpt-4o-mini", label: "GPT-4o Mini (Fast & Vision)" },
    { value: "gpt-4o", label: "GPT-4o (Vision)" },
    { value: "gpt-4.1-mini", label: "GPT-4.1 Mini" },
    { value: "gpt-4.1", label: "GPT-4.1" },
  ],
  anthropic: [
    {
      value: "claude-sonnet-4-20250514",
      label: "Claude Sonnet 4 (Recommended)",
    },
    { value: "claude-3-7-sonnet-latest", label: "Claude 3.7 Sonnet" },
    { value: "claude-3-5-haiku-latest", label: "Claude 3.5 Haiku" },
  ],
  openai_compatible: [
    { value: "openai/gpt-4o-mini", label: "OpenRouter: openai/gpt-4o-mini" },
    {
      value: "anthropic/claude-sonnet-4",
      label: "OpenRouter: anthropic/claude-sonnet-4",
    },
    { value: "deepseek-chat", label: "DeepSeek Chat" },
    {
      value: "llama-3.3-70b-versatile",
      label: "Groq: llama-3.3-70b-versatile",
    },
  ],
};

function defaultModelFor(provider: AiProviderId): string {
  return MODEL_PRESETS[provider][0].value;
}

function normalizeProviderId(raw?: string | null): AiProviderId {
  if (raw === "openai" || raw === "anthropic" || raw === "openai_compatible") {
    return raw;
  }
  return "gemini";
}

function SettingsDialogBody({
  onOpenChange,
}: {
  onOpenChange: (open: boolean) => void;
}) {
  const inTauri = isTauriRuntime();
  const [loading, setLoading] = React.useState(inTauri);
  const [saving, setSaving] = React.useState(false);
  const [config, setConfig] = React.useState<AppConfigPublic | null>(null);
  const [providerInput, setProviderInput] =
    React.useState<AiProviderId>("gemini");
  const [apiKeyInput, setApiKeyInput] = React.useState("");
  const [modelInput, setModelInput] = React.useState("gemini-3.7-flash");
  const [baseUrlInput, setBaseUrlInput] = React.useState("");
  const [updaterUrlInput, setUpdaterUrlInput] = React.useState("");
  const [updaterPubkeyInput, setUpdaterPubkeyInput] = React.useState("");
  const [checkingUpdate, setCheckingUpdate] = React.useState(false);
  const [installingUpdate, setInstallingUpdate] = React.useState(false);
  const [updateResult, setUpdateResult] =
    React.useState<UpdateCheckResult | null>(null);
  const [updateError, setUpdateError] = React.useState<string | null>(null);
  const [savedMsg, setSavedMsg] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!inTauri) return;
    let cancelled = false;
    tauriClient
      .getAppConfig()
      .then((cfg) => {
        if (cancelled) return;
        const p = normalizeProviderId(cfg.provider);
        setConfig(cfg);
        setProviderInput(p);
        setModelInput(cfg.model || cfg.geminiModel || defaultModelFor(p));
        setBaseUrlInput(cfg.baseUrl || "");
        setUpdaterUrlInput(cfg.updaterEndpoint || "");
        setUpdaterPubkeyInput(cfg.updaterPubkey || "");
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [inTauri]);

  const handleProviderChange = (next: AiProviderId) => {
    setProviderInput(next);
    setModelInput(defaultModelFor(next));
    if (next === "openai_compatible" && !baseUrlInput.trim()) {
      setBaseUrlInput("https://openrouter.ai/api/v1");
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inTauri) return;
    setError(null);
    setSavedMsg(null);
    setSaving(true);
    try {
      const updated = await tauriClient.saveAppConfig({
        provider: providerInput,
        apiKey: apiKeyInput.trim() ? apiKeyInput.trim() : undefined,
        model: modelInput.trim() || defaultModelFor(providerInput),
        baseUrl:
          providerInput === "openai_compatible" ? baseUrlInput.trim() : "",
        updaterEndpoint: updaterUrlInput.trim(),
        updaterPubkey: updaterPubkeyInput.trim(),
      });
      setConfig(updated);
      setApiKeyInput("");
      setSavedMsg("Settings saved locally to your private AppData config.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleClearKey = async () => {
    if (!inTauri) return;
    setError(null);
    setSavedMsg(null);
    setSaving(true);
    try {
      const updated = await tauriClient.saveAppConfig({
        provider: providerInput,
        apiKey: "",
        model: modelInput.trim() || defaultModelFor(providerInput),
      });
      setConfig(updated);
      setApiKeyInput("");
      setSavedMsg("API key removed from local config.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleCheckUpdates = async () => {
    if (!inTauri) return;
    setCheckingUpdate(true);
    setUpdateError(null);
    setUpdateResult(null);
    try {
      const res = await tauriClient.checkForUpdates(
        updaterUrlInput.trim() || null
      );
      setUpdateResult(res);
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (!inTauri) return;
    setInstallingUpdate(true);
    setUpdateError(null);
    try {
      await tauriClient.installUpdate(updaterUrlInput.trim() || null);
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : String(err));
      setInstallingUpdate(false);
    }
  };

  const presets = MODEL_PRESETS[providerInput];
  const isPresetModel = presets.some((p) => p.value === modelInput);

  return (
    <>
      <DialogHeader
        title="Desktop Settings & AI Provider"
        subtitle="Stored privately in your local AppData folder — never shared"
        onClose={() => onOpenChange(false)}
      />

      <div className="space-y-4 p-5">
        {!inTauri ? (
          <div className="rounded-lg border border-[#1e2633] bg-[#090b0f] p-4 text-xs text-slate-300">
            <p className="font-medium text-slate-100">
              Web Server Mode Detected
            </p>
            <p className="mt-1 text-slate-400">
              In web mode, AI configuration is read from{" "}
              <code className="font-mono text-sky-400">.env.local</code>. When
              running the Windows Desktop (.exe) app, each user manages their
              own provider and API key right here.
            </p>
          </div>
        ) : loading ? (
          <div className="flex items-center justify-center py-8 text-xs text-slate-400">
            <Loader2 className="mr-2 h-4 w-4 animate-spin text-sky-400" />
            Loading local configuration...
          </div>
        ) : (
          <form onSubmit={handleSave} className="space-y-4">
            <div className="rounded-lg border border-[#1e2633] bg-[#090b0f] p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-medium text-slate-300">
                  <KeyRound className="h-3.5 w-3.5 text-sky-400" />
                  Current API Key Status
                </span>
                {config?.hasApiKey ? (
                  <span className="font-mono text-emerald-400">
                    Configured ({config.maskedApiKey})
                  </span>
                ) : (
                  <span className="font-mono text-amber-400">
                    Not configured
                  </span>
                )}
              </div>
              <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-slate-500">
                <Shield className="h-3 w-3 shrink-0" />
                Saved in{" "}
                <code className="font-mono text-slate-400">
                  %APPDATA%\com.tradingjournal.app\config.json
                </code>
              </p>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-400">
                AI Provider
              </label>
              <Select
                value={providerInput}
                onChange={(e) =>
                  handleProviderChange(e.target.value as AiProviderId)
                }
                className="text-xs"
              >
                {PROVIDER_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
            </div>

            {providerInput === "openai_compatible" && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-400">
                  Base URL (OpenAI-Compatible Endpoint)
                </label>
                <Input
                  type="url"
                  value={baseUrlInput}
                  onChange={(e) => setBaseUrlInput(e.target.value)}
                  placeholder="https://openrouter.ai/api/v1"
                  className="font-mono text-xs"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Examples: https://openrouter.ai/api/v1 ·
                  https://api.groq.com/openai/v1 ·
                  https://api.deepseek.com/v1 · http://localhost:11434/v1
                </p>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-400">
                  Model Preset
                </label>
                <Select
                  value={isPresetModel ? modelInput : "__custom__"}
                  onChange={(e) => {
                    if (e.target.value !== "__custom__") {
                      setModelInput(e.target.value);
                    }
                  }}
                  className="font-mono text-xs"
                >
                  {presets.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                  {!isPresetModel && (
                    <option value="__custom__">Custom Model ID</option>
                  )}
                </Select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-400">
                  Model ID (Editable)
                </label>
                <Input
                  type="text"
                  value={modelInput}
                  onChange={(e) => setModelInput(e.target.value)}
                  placeholder="e.g. gpt-4o-mini"
                  className="font-mono text-xs"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-400">
                {config?.hasApiKey
                  ? "Replace API Key (leave blank to keep current)"
                  : "API Key"}
              </label>
              <Input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder={
                  providerInput === "openai"
                    ? "sk-..."
                    : providerInput === "anthropic"
                    ? "sk-ant-..."
                    : providerInput === "openai_compatible"
                    ? "sk-or-... or provider key"
                    : "AIza... or AQ..."
                }
                className="font-mono text-xs"
              />
            </div>

            <div className="space-y-3 rounded-lg border border-[#1e2633] bg-[#090b0f] p-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="block text-xs font-semibold text-slate-200">
                    Desktop Auto-Updater
                  </span>
                  <span className="block text-[11px] text-slate-500">
                    Point to a GitHub Releases{" "}
                    <code className="font-mono text-slate-400">latest.json</code>{" "}
                    feed when ready
                  </span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={checkingUpdate || installingUpdate}
                  onClick={handleCheckUpdates}
                >
                  {checkingUpdate ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5 text-sky-400" />
                  )}
                  Check for Updates
                </Button>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-400">
                    Update Feed URL (optional)
                  </label>
                  <Input
                    type="url"
                    value={updaterUrlInput}
                    onChange={(e) => setUpdaterUrlInput(e.target.value)}
                    placeholder="https://github.com/user/repo/releases/latest/download/latest.json"
                    className="font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-400">
                    Updater Public Key (optional)
                  </label>
                  <Input
                    type="text"
                    value={updaterPubkeyInput}
                    onChange={(e) => setUpdaterPubkeyInput(e.target.value)}
                    placeholder="minisign public key..."
                    className="font-mono text-[11px]"
                  />
                </div>
              </div>

              {updateError && (
                <p className="rounded border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-400">
                  {updateError}
                </p>
              )}

              {updateResult && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#1e2633] bg-[#0f131b] px-2.5 py-2 text-[11px]">
                  <div className="text-slate-300">
                    <span className="font-mono text-slate-400">
                      v{updateResult.currentVersion}
                    </span>
                    {" · "}
                    <span>{updateResult.message}</span>
                  </div>
                  {updateResult.updateAvailable && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={installingUpdate}
                      onClick={handleInstallUpdate}
                    >
                      {installingUpdate ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      Download &amp; Install
                    </Button>
                  )}
                </div>
              )}
            </div>

            {error && (
              <p className="rounded border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
                {error}
              </p>
            )}

            {savedMsg && (
              <p className="flex items-center gap-1.5 rounded border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                {savedMsg}
              </p>
            )}

            <div className="flex items-center justify-between gap-2 border-t border-[#1e2633] pt-3">
              <div>
                {config?.hasApiKey && (
                  <Button
                    type="button"
                    size="sm"
                    variant="danger"
                    disabled={saving}
                    onClick={handleClearKey}
                  >
                    Clear Key
                  </Button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenChange(false)}
                >
                  Close
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                  Save Settings
                </Button>
              </div>
            </div>
          </form>
        )}
      </div>
    </>
  );
}

export function SettingsDialog({ open, onOpenChange }: SettingsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} maxWidthClass="max-w-lg">
      {open && <SettingsDialogBody onOpenChange={onOpenChange} />}
    </Dialog>
  );
}
