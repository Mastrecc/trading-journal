import crypto from "node:crypto";
import type {
  EmotionTag,
  PlaybookSetup,
  SelfSetupGrade,
} from "@/types/trading";
import { parseCsvRows, type AssetType } from "@/lib/importers/thinkorswim";
import { calculateNetPnl } from "@/lib/metrics";
import {
  EMOTION_TAGS,
  QUICK_MISTAKE_TAGS,
  SELF_SETUP_GRADES,
} from "@/lib/validations/trade";

export interface ChartRecapParsedTrade {
  importHash: string;
  symbol: string;
  assetType: AssetType;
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
  setupId: string | null;
  setupName: string | null;
  tags: string[];
  mistakes: string[];
  selfSetupGrade: SelfSetupGrade | null;
  emotionTag: EmotionTag | null;
  notes: string | null;
  status: "CLOSED";
  warnings: string[];
  fills: [];
}

export interface ChartRecapParseResult {
  sectionFound: "ChartRecap CSV";
  totalFills: number;
  closedTrades: ChartRecapParsedTrade[];
  incompletePositions: [];
}

function sha256(input: string): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

function normalizeHeader(h: string): string {
  return h
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, " ")
    .replace(/&/g, "and");
}

function findColumnIndex(headers: string[], aliases: string[]): number {
  const normalized = headers.map(normalizeHeader);
  for (const alias of aliases) {
    const idx = normalized.indexOf(normalizeHeader(alias));
    if (idx !== -1) return idx;
  }
  return -1;
}

function parseNumberStrict(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[$,\s%]/g, "").trim();
  if (!cleaned || cleaned === "--" || cleaned === "-" || cleaned === "N/A") {
    return null;
  }
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function parseFlexibleDate(
  dateRaw: string | undefined,
  timeRaw?: string | undefined
): string | null {
  const d = (dateRaw ?? "").trim();
  const t = (timeRaw ?? "").trim();
  if (!d && !t) return null;

  const combined = t && !d.includes(":") ? `${d} ${t}` : d;

  // MM/DD/YY(YY) [HH:MM[:SS]]
  const slashMatch = combined.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/
  );
  if (slashMatch) {
    const [, mm, dd, yy, hh = "12", min = "00", ss = "00"] = slashMatch;
    const year = yy.length === 2 ? 2000 + Number(yy) : Number(yy);
    const iso = `${year}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}T${hh.padStart(
      2,
      "0"
    )}:${min}:${ss}.000Z`;
    const parsed = new Date(iso);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  // YYYY-MM-DD [HH:MM[:SS]] or ISO
  const normalized = combined.includes("T")
    ? combined
    : combined.includes(" ")
    ? combined.replace(" ", "T")
    : `${combined}T12:00:00`;

  const parsed = new Date(
    normalized.endsWith("Z") || /[+-]\d{2}:?\d{2}$/.test(normalized)
      ? normalized
      : `${normalized}Z`
  );
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function detectAssetType(symbol: string, rawAssetType?: string): AssetType {
  const assetUpper = (rawAssetType ?? "").toUpperCase();
  if (
    assetUpper.includes("OPT") ||
    assetUpper === "CALL" ||
    assetUpper === "PUT"
  ) {
    return "OPTION";
  }
  if (assetUpper.includes("STOCK") || assetUpper.includes("EQUITY")) {
    return "STOCK";
  }
  // Option contract heuristic: e.g. "SPY 18DEC26 590C", "SPY261218C00590000", "SPY 590 CALL"
  const symUpper = symbol.toUpperCase();
  if (
    /\d{2}[A-Z]{3}\d{2}\s+\d+(?:\.\d+)?[CP]$/.test(symUpper) ||
    /^[A-Z]{1,6}\d{6}[CP]\d+$/.test(symUpper) ||
    /\b(CALL|PUT)\b/.test(symUpper)
  ) {
    return "OPTION";
  }
  return "STOCK";
}

function splitMultiValue(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[,;|]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function normalizeMistake(raw: string): string {
  const lower = raw.trim().toLowerCase();
  const known = QUICK_MISTAKE_TAGS.find((m) => m.toLowerCase() === lower);
  if (known) return known;
  if (lower.includes("fomo")) return "FOMO";
  if (lower.includes("revenge")) return "Revenge";
  if (lower.includes("oversiz")) return "Oversized";
  if (lower.includes("early")) return "Early exit";
  if (lower.includes("no stop") || lower.includes("without stop"))
    return "No stop";
  if (lower.includes("chas")) return "Chased";
  if (lower.includes("hesit")) return "Hesitated";
  return raw.trim();
}

function normalizeSetupGrade(raw: string | undefined): SelfSetupGrade | null {
  if (!raw) return null;
  const upper = raw.trim().toUpperCase();
  if ((SELF_SETUP_GRADES as readonly string[]).includes(upper)) {
    return upper as SelfSetupGrade;
  }
  if (upper === "A+" || upper === "A") return "EXCELLENT";
  if (upper === "B+" || upper === "B") return "GOOD";
  if (upper === "C+" || upper === "C") return "AVERAGE";
  if (upper === "D") return "POOR";
  if (upper === "F") return "BAD";
  return null;
}

function normalizeEmotionTag(raw: string | undefined): EmotionTag | null {
  if (!raw) return null;
  const upper = raw.trim().toUpperCase().replace(/\s+/g, "_");
  if ((EMOTION_TAGS as readonly string[]).includes(upper)) {
    return upper as EmotionTag;
  }
  if (upper.includes("ANXIOUS")) return "NERVOUS";
  if (upper.includes("TILT")) return "REVENGE";
  return null;
}

export function isChartRecapHeaders(headers: string[]): boolean {
  const hasSymbol =
    findColumnIndex(headers, ["Symbol", "Ticker", "Instrument"]) !== -1;
  const hasSide =
    findColumnIndex(headers, ["Side", "Direction", "Type", "Action"]) !== -1;
  const hasPnlOrPrices =
    findColumnIndex(headers, [
      "Net P&L",
      "Net PnL",
      "P&L",
      "PnL",
      "Gross P&L",
      "Gross PnL",
      "Entry Price",
    ]) !== -1;
  return hasSymbol && hasSide && hasPnlOrPrices;
}

export function parseChartRecapCsv(
  rawCsv: string,
  accountId: string,
  existingSetups: PlaybookSetup[] = []
): ChartRecapParseResult {
  const rows = parseCsvRows(rawCsv).filter((r) => r.some((c) => c !== ""));
  if (rows.length < 2) {
    throw new Error("ChartRecap CSV is empty or has no data rows.");
  }

  const headerIdx = rows.findIndex((r) => isChartRecapHeaders(r));
  if (headerIdx === -1) {
    throw new Error(
      "Could not detect ChartRecap / closed-trade columns (Symbol, Side/Direction, Net P&L or Entry Price)."
    );
  }

  const headers = rows[headerIdx];
  const col = (aliases: string[]) => findColumnIndex(headers, aliases);

  const symbolCol = col(["Symbol", "Ticker", "Instrument"]);
  const sideCol = col(["Side", "Direction", "Type", "Action"]);
  const assetTypeCol = col(["Asset Type", "Asset", "Instrument Type"]);
  const entryDateCol = col([
    "Entry Date",
    "Opened At",
    "Open Date",
    "Date",
    "Entry Time",
  ]);
  const entryTimeCol = col(["Entry Time", "Open Time", "Time"]);
  const exitDateCol = col([
    "Exit Date",
    "Closed At",
    "Close Date",
    "Exit Time",
  ]);
  const exitTimeCol = col(["Exit Time", "Close Time"]);

  const netPnlCol = col(["Net P&L", "Net PnL", "P&L", "PnL", "Profit"]);
  const grossPnlCol = col(["Gross P&L", "Gross PnL", "Gross Profit"]);
  const feesCol = col(["Fees", "Fee", "Commissions", "Commission"]);
  const riskCol = col(["Planned Risk", "Initial Risk", "Risk", "1R"]);

  const entryPriceCol = col(["Entry Price", "Avg Entry", "Open Price"]);
  const exitPriceCol = col(["Exit Price", "Avg Exit", "Close Price"]);
  const qtyCol = col(["Quantity", "Qty", "Contracts", "Shares", "Size"]);

  const setupCol = col(["Setup", "Playbook", "Playbook Setup", "Strategy"]);
  const tagsCol = col(["Tags", "Tag"]);
  const mistakesCol = col(["Mistakes", "Mistake", "Errors"]);
  const gradeCol = col(["Setup Grade", "Grade", "Self Grade"]);
  const emotionCol = col(["Emotional State", "Emotion", "Mindset"]);
  const notesCol = col(["Notes", "Note", "Thesis", "Review", "Comments"]);

  const setupByName = new Map(
    existingSetups.map((s) => [s.name.trim().toLowerCase(), s])
  );

  const closedTrades: ChartRecapParsedTrade[] = [];

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i];
    const symbol = (r[symbolCol] ?? "").trim().toUpperCase();
    if (!symbol) continue;

    const rawSide = (r[sideCol] ?? "").trim().toUpperCase();
    let side: "LONG" | "SHORT" | null = null;
    if (rawSide === "LONG" || rawSide === "BUY" || rawSide === "BOT") {
      side = "LONG";
    } else if (
      rawSide === "SHORT" ||
      rawSide === "SELL" ||
      rawSide === "SOLD"
    ) {
      side = "SHORT";
    }
    if (!side) continue;

    const assetType = detectAssetType(
      symbol,
      assetTypeCol >= 0 ? r[assetTypeCol] : undefined
    );
    const multiplier = assetType === "OPTION" ? 100 : 1;

    const openedAt =
      parseFlexibleDate(
        entryDateCol >= 0 ? r[entryDateCol] : undefined,
        entryTimeCol >= 0 && entryTimeCol !== entryDateCol
          ? r[entryTimeCol]
          : undefined
      ) ?? new Date().toISOString();

    const closedAt =
      exitDateCol >= 0
        ? parseFlexibleDate(
            r[exitDateCol],
            exitTimeCol >= 0 && exitTimeCol !== exitDateCol
              ? r[exitTimeCol]
              : undefined
          )
        : null;

    const fees = Math.abs(
      (feesCol >= 0 ? parseNumberStrict(r[feesCol]) : null) ?? 0
    );
    const rawGross =
      grossPnlCol >= 0 ? parseNumberStrict(r[grossPnlCol]) : null;
    const rawNet = netPnlCol >= 0 ? parseNumberStrict(r[netPnlCol]) : null;

    const entryP =
      entryPriceCol >= 0 ? parseNumberStrict(r[entryPriceCol]) : null;
    const exitP =
      exitPriceCol >= 0 ? parseNumberStrict(r[exitPriceCol]) : null;
    const qtyVal =
      qtyCol >= 0 ? Math.abs(parseNumberStrict(r[qtyCol]) ?? 0) : 0;

    let grossPnl = 0;
    if (rawGross !== null) {
      grossPnl = Number(rawGross.toFixed(2));
    } else if (rawNet !== null) {
      grossPnl = Number((rawNet + fees).toFixed(2));
    } else if (entryP !== null && exitP !== null && qtyVal > 0) {
      const diff = side === "LONG" ? exitP - entryP : entryP - exitP;
      grossPnl = Number((diff * qtyVal * multiplier).toFixed(2));
    } else {
      continue;
    }

    const netPnl = calculateNetPnl(grossPnl, fees);
    const plannedRiskRaw = riskCol >= 0 ? parseNumberStrict(r[riskCol]) : null;
    const plannedRisk =
      plannedRiskRaw !== null && plannedRiskRaw > 0
        ? Number(plannedRiskRaw.toFixed(2))
        : null;

    const tags = splitMultiValue(tagsCol >= 0 ? r[tagsCol] : undefined);
    const mistakes = splitMultiValue(
      mistakesCol >= 0 ? r[mistakesCol] : undefined
    ).map(normalizeMistake);

    let setupId: string | null = null;
    let setupName: string | null = null;
    const rawSetup = setupCol >= 0 ? (r[setupCol] ?? "").trim() : "";
    if (rawSetup) {
      const matched = setupByName.get(rawSetup.toLowerCase());
      if (matched) {
        setupId = matched.id;
        setupName = matched.name;
      } else if (!tags.includes(rawSetup)) {
        tags.push(rawSetup);
      }
    }

    const selfSetupGrade = normalizeSetupGrade(
      gradeCol >= 0 ? r[gradeCol] : undefined
    );
    const emotionTag = normalizeEmotionTag(
      emotionCol >= 0 ? r[emotionCol] : undefined
    );
    const notes =
      notesCol >= 0 && (r[notesCol] ?? "").trim()
        ? r[notesCol].trim()
        : null;

    const importHash = sha256(
      `${accountId}|chartrecap|${symbol}|${side}|${openedAt}|${
        closedAt ?? ""
      }|${netPnl.toFixed(2)}`
    );

    closedTrades.push({
      importHash,
      symbol,
      assetType,
      side,
      openedAt,
      closedAt,
      grossPnl,
      fees,
      netPnl,
      entryPrice: entryP !== null ? Number(entryP.toFixed(2)) : null,
      exitPrice: exitP !== null ? Number(exitP.toFixed(2)) : null,
      quantity: qtyVal > 0 ? qtyVal : null,
      plannedRisk,
      setupId,
      setupName,
      tags: Array.from(new Set(tags)),
      mistakes: Array.from(new Set(mistakes)),
      selfSetupGrade,
      emotionTag,
      notes,
      status: "CLOSED",
      warnings: [],
      fills: [],
    });
  }

  return {
    sectionFound: "ChartRecap CSV",
    totalFills: closedTrades.length,
    closedTrades,
    incompletePositions: [],
  };
}
