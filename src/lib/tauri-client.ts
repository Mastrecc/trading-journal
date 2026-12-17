import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import type {
  Account,
  PlaybookSetup,
  TradeAiReview,
  TradeWithRelations,
  DashboardMetrics,
  EquityCurvePoint,
  DailyPnlSummary,
  SetupPerformanceRow,
} from "@/types/trading";
import type { DisciplinePulseSummary } from "@/lib/discipline";
import type { CoachReviewItem } from "@/components/coach/CoachPageClient";

export type AiProviderId =
  | "gemini"
  | "openai"
  | "anthropic"
  | "openai_compatible";

export interface AppConfigPublic {
  provider: AiProviderId | string;
  hasApiKey: boolean;
  maskedApiKey: string | null;
  model: string;
  baseUrl: string | null;
  updaterEndpoint: string | null;
  updaterPubkey: string | null;
  geminiModel: string;
}

export interface SaveAppConfigInput {
  provider?: AiProviderId | string | null;
  apiKey?: string | null;
  model?: string | null;
  baseUrl?: string | null;
  updaterEndpoint?: string | null;
  updaterPubkey?: string | null;
  geminiApiKey?: string | null;
  geminiModel?: string | null;
}

export interface UpdateCheckResult {
  configured: boolean;
  updateAvailable: boolean;
  currentVersion: string;
  latestVersion: string | null;
  releaseNotes: string | null;
  message: string;
}

export interface DashboardPayload {
  metrics: DashboardMetrics;
  disciplinePulse: DisciplinePulseSummary;
  equityCurve: EquityCurvePoint[];
  dailyMap: Record<string, DailyPnlSummary>;
  setupBreakdown: SetupPerformanceRow[];
  recentTrades: TradeWithRelations[];
}

export interface TauriCsvPreviewTrade {
  importHash: string;
  symbol: string;
  assetType: "STOCK" | "OPTION";
  contractType: string;
  dte: number | null;
  side: "LONG" | "SHORT";
  openedAt: string;
  closedAt: string | null;
  grossPnl: number;
  fees: number;
  netPnl: number;
  entryPrice: number | null;
  exitPrice: number | null;
  quantity: number | null;
  plannedRisk: number | null;
  setupName: string | null;
  tags: string[];
  mistakes: string[];
  selfSetupGrade: string | null;
  emotionTag: string | null;
  notes: string | null;
  status: "NEW" | "DUPLICATE" | "OPEN_INCOMPLETE";
  warnings: string[];
  fillCount: number;
}

export type CsvSourceFormat =
  | "THINKORSWIM"
  | "IBKR"
  | "TASTYTRADE"
  | "CHARTRECAP";

export interface TauriCsvPreviewResponse {
  sourceFormat: CsvSourceFormat;
  sectionFound: string;
  summary: {
    totalFills: number;
    closedTrades: number;
    newTrades: number;
    duplicateTrades: number;
    incompletePositions: number;
    estimatedNetPnl: number;
  };
  trades: TauriCsvPreviewTrade[];
}

export interface TauriCsvCommitResponse {
  sourceFormat: CsvSourceFormat;
  insertedCount: number;
  skippedDuplicates: number;
  skippedIncomplete: number;
  tradeIds: string[];
}

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export function isMissingApiKeyError(message: string): boolean {
  return message.includes("MISSING_API_KEY");
}

export function toTauriHref(href: string): string {
  const [pathPart, queryPart] = href.split("?");
  const normalizedPath =
    pathPart === "/" || pathPart.endsWith("/") ? pathPart : `${pathPart}/`;
  return queryPart ? `${normalizedPath}?${queryPart}` : normalizedPath;
}

export function navigateApp(
  router: { push: (href: string) => void },
  href: string
): void {
  if (isTauriRuntime()) {
    window.location.assign(toTauriHref(href));
  } else {
    router.push(href);
  }
}

let cachedUploadsDir: string | null = null;

export async function ensureUploadsRootCached(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  if (cachedUploadsDir) return cachedUploadsDir;
  cachedUploadsDir = await invoke<string>("get_uploads_dir");
  return cachedUploadsDir;
}

export function resolveSnapshotSrc(
  filePath: string,
  uploadsDirOverride?: string | null
): string {
  if (!isTauriRuntime() || !filePath.startsWith("/uploads/")) {
    return filePath;
  }
  const base = uploadsDirOverride ?? cachedUploadsDir;
  if (!base) return filePath;
  const isWindows = base.includes("\\") || /^[A-Za-z]:/.test(base);
  const targetSep = isWindows ? "\\" : "/";
  const rel = filePath
    .replace(/^\/uploads\//, "")
    .replace(/[\\/]+/g, targetSep);
  const trimmedBase = base.replace(/[\\/]+$/, "");
  return convertFileSrc(`${trimmedBase}${targetSep}${rel}`);
}

export const tauriClient = {
  // Config
  getAppConfig: () => invoke<AppConfigPublic>("get_app_config"),
  saveAppConfig: (input: SaveAppConfigInput) =>
    invoke<AppConfigPublic>("save_app_config", { input }),

  // Accounts
  listAccounts: () => invoke<Account[]>("list_accounts"),
  createAccount: (input: {
    name: string;
    broker?: string;
    accountType?: string;
    initialBalance?: number;
  }) => invoke<Account>("create_account", { input }),
  updateAccount: (input: {
    id: string;
    name: string;
    broker?: string;
    accountType?: string;
    initialBalance?: number;
  }) => invoke<Account>("update_account", { input }),
  deleteAccount: (id: string) => invoke<boolean>("delete_account", { id }),

  // Playbooks
  listPlaybooks: () => invoke<PlaybookSetup[]>("list_playbooks"),
  upsertPlaybook: (input: {
    id?: string | null;
    name: string;
    description?: string | null;
    color?: string;
    rules?: string[];
    targetR?: number | null;
    sessionWindow?: string | null;
  }) => invoke<PlaybookSetup>("upsert_playbook", { input }),
  deletePlaybook: (id: string) => invoke<boolean>("delete_playbook", { id }),

  // Trades
  listTrades: (filters?: {
    accountId?: string;
    symbol?: string;
    side?: string;
    setupId?: string;
    from?: string;
    to?: string;
    flaggedOnly?: boolean;
    tag?: string;
  }) => invoke<TradeWithRelations[]>("list_trades", { filters: filters ?? null }),

  getTradeDetail: (id: string) =>
    invoke<TradeWithRelations>("get_trade_detail", { id }),

  createTrade: (input: Record<string, unknown>) =>
    invoke<TradeWithRelations>("create_trade", { input }),

  updateTrade: (input: Record<string, unknown>) =>
    invoke<TradeWithRelations>("update_trade", { input }),

  deleteTrade: (id: string) => invoke<boolean>("delete_trade", { id }),

  // Dashboard
  getDashboardData: (accountId?: string) =>
    invoke<DashboardPayload>("get_dashboard_data", {
      accountId: accountId ?? null,
    }),

  // Snapshots
  saveTradeSnapshot: async (file: File) => {
    const buffer = await file.arrayBuffer();
    const bytes = Array.from(new Uint8Array(buffer));
    return invoke<{
      filePath: string;
      absolutePath: string;
      mimeType: string;
      size: number;
    }>("save_trade_snapshot", {
      bytes,
      mimeType: file.type || "image/png",
    });
  },
  deleteTradeSnapshot: (snapshotId: string | null, filePath: string) =>
    invoke<boolean>("delete_trade_snapshot", { snapshotId, filePath }),

  // CSV Import
  previewCsvImport: (csvText: string, accountId: string) =>
    invoke<TauriCsvPreviewResponse>("preview_csv_import", {
      csvText,
      accountId,
    }),
  commitCsvImport: (
    csvText: string,
    accountId: string,
    selectedHashes?: string[]
  ) =>
    invoke<TauriCsvCommitResponse>("commit_csv_import", {
      csvText,
      accountId,
      selectedHashes: selectedHashes ?? null,
    }),

  // Backup
  createBackupZip: (destPath?: string) =>
    invoke<string>("create_backup_zip", { destPath: destPath ?? null }),

  // AI
  analyzeTrade: (tradeId: string, model?: string) =>
    invoke<TradeAiReview>("analyze_trade", {
      tradeId,
      model: model ?? null,
    }),
  suggestTags: (input: {
    symbol?: string;
    side?: string;
    grossPnl?: number | null;
    plannedRisk?: number | null;
    setupName?: string | null;
    notes?: string | null;
    filePath?: string | null;
  }) =>
    invoke<{
      tags: string[];
      mistakes: string[];
      emotionTag: string | null;
      selfSetupGrade: string | null;
    }>("suggest_tags", { input }),
  generateCoachReview: (input: {
    accountId: string;
    periodType: "DAILY" | "WEEKLY";
    periodStart: string;
    periodEnd: string;
    model?: string;
  }) => invoke<CoachReviewItem>("generate_coach_review", { input }),
  listCoachReviews: (accountId?: string, periodType?: string) =>
    invoke<CoachReviewItem[]>("list_coach_reviews", {
      accountId: accountId ?? null,
      periodType: periodType ?? null,
    }),

  // Desktop Auto-Updater
  checkForUpdates: (endpointOverride?: string | null) =>
    invoke<UpdateCheckResult>("check_for_updates", {
      endpointOverride: endpointOverride ?? null,
    }),
  installUpdate: (endpointOverride?: string | null) =>
    invoke<string>("install_update", {
      endpointOverride: endpointOverride ?? null,
    }),
};
