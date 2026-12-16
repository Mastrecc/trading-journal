import crypto from "node:crypto";
import { calculateNetPnl } from "@/lib/metrics";

export type AssetType = "STOCK" | "OPTION";

export interface NormalizedFill {
  executedAt: string;
  side: "BUY" | "SELL";
  quantity: number;
  price: number;
  commission: number;
  posEffect: "TO OPEN" | "TO CLOSE" | "UNKNOWN";
  assetType: AssetType;
  multiplier: number;
  underlying: string;
  instrumentKey: string;
  displaySymbol: string;
  spread: string;
  fillHash: string;
  sourceOrder: number;
}

export interface GroupedTradeFill {
  executedAt: string;
  side: "BUY" | "SELL";
  quantity: number;
  price: number;
  commission: number;
  fillHash: string;
}

export interface ParsedGroupedTrade {
  importHash: string;
  instrumentKey: string;
  symbol: string;
  assetType: AssetType;
  side: "LONG" | "SHORT";
  openedAt: string;
  closedAt: string | null;
  grossPnl: number;
  fees: number;
  netPnl: number;
  status: "CLOSED" | "OPEN_INCOMPLETE";
  warnings: string[];
  fills: GroupedTradeFill[];
}

export interface ThinkorswimParseResult {
  sectionFound: "Account Trade History" | "Filled Orders";
  totalFills: number;
  closedTrades: ParsedGroupedTrade[];
  incompletePositions: ParsedGroupedTrade[];
}

const MONTHS: Record<string, number> = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
};

/**
 * Parses CSV text into a 2D array of trimmed cell strings, handling quoted fields and CRLF.
 */
export function parseCsvRows(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\r" && next === "\n") {
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = "";
      i++;
    } else if (ch === "\n" || ch === "\r") {
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    rows.push(row);
  }

  return rows;
}

function isRowBlank(row: string[]): boolean {
  return row.every((c) => c === "");
}

function parseNumeric(val: string | undefined): number {
  if (!val) return 0;
  const cleaned = val.replace(/[$,\s]/g, "");
  if (!cleaned || cleaned === "--") return 0;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : 0;
}

function parseTosDateTime(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Format: MM/DD/YY HH:MM:SS or MM/DD/YYYY HH:MM:SS
  const slashMatch = trimmed.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/
  );
  if (slashMatch) {
    const [, mm, dd, yy, hh, min, ss = "00"] = slashMatch;
    const year = yy.length === 2 ? 2000 + Number(yy) : Number(yy);
    const iso = `${year}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}T${hh.padStart(2, "0")}:${min}:${ss}.000Z`;
    const parsed = new Date(iso);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  // Format: YYYY-MM-DD HH:MM:SS or ISO
  const normalized = trimmed.includes("T") ? trimmed : trimmed.replace(" ", "T");
  const parsed = new Date(normalized.endsWith("Z") ? normalized : `${normalized}Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function parseOptionExpiration(raw: string): {
  isoDate: string;
  compact: string;
} | null {
  const trimmed = raw.trim().toUpperCase();
  if (!trimmed) return null;

  // Format: "18 DEC 26" or "18 DEC 2026"
  const textMatch = trimmed.match(/^(\d{1,2})\s+([A-Z]{3})\s+(\d{2,4})$/);
  if (textMatch) {
    const [, ddStr, monStr, yyStr] = textMatch;
    const mon = MONTHS[monStr];
    if (!mon) return null;
    const year = yyStr.length === 2 ? 2000 + Number(yyStr) : Number(yyStr);
    const yy = String(year).slice(-2);
    return {
      isoDate: `${year}-${String(mon).padStart(2, "0")}-${ddStr.padStart(2, "0")}`,
      compact: `${ddStr.padStart(2, "0")}${monStr}${yy}`,
    };
  }

  // Format: MM/DD/YY
  const slashMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (slashMatch) {
    const [, mmStr, ddStr, yyStr] = slashMatch;
    const year = yyStr.length === 2 ? 2000 + Number(yyStr) : Number(yyStr);
    const monName =
      Object.entries(MONTHS).find(([, n]) => n === Number(mmStr))?.[0] ?? mmStr;
    return {
      isoDate: `${year}-${mmStr.padStart(2, "0")}-${ddStr.padStart(2, "0")}`,
      compact: `${ddStr.padStart(2, "0")}${monName}${String(year).slice(-2)}`,
    };
  }

  return null;
}

function sha256(input: string): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

interface CashCommissionEntry {
  executedAt: string;
  description: string;
  fee: number;
  used: boolean;
}

function extractCashBalanceCommissions(rows: string[][]): CashCommissionEntry[] {
  const entries: CashCommissionEntry[] = [];
  const startIdx = rows.findIndex((r) =>
    r.some((c) => c.toUpperCase() === "CASH BALANCE")
  );
  if (startIdx === -1) return entries;

  let headerIdx = -1;
  for (let i = startIdx + 1; i < Math.min(startIdx + 5, rows.length); i++) {
    const upper = rows[i].map((c) => c.toUpperCase());
    if (upper.includes("DATE") && upper.includes("TYPE")) {
      headerIdx = i;
      break;
    }
  }
  if (headerIdx === -1) return entries;

  const headers = rows[headerIdx].map((h) => h.toUpperCase());
  const dateCol = headers.indexOf("DATE");
  const timeCol = headers.indexOf("TIME");
  const typeCol = headers.indexOf("TYPE");
  const descCol = headers.indexOf("DESCRIPTION");
  const miscCol = headers.findIndex((h) => h.includes("MISC"));
  const commCol = headers.findIndex((h) => h.includes("COMMISSIONS"));

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i];
    if (isRowBlank(r)) break;
    if ((r[typeCol] ?? "").toUpperCase() !== "TRD") continue;

    const dt = parseTosDateTime(`${r[dateCol] ?? ""} ${r[timeCol] ?? ""}`);
    if (!dt) continue;

    const misc = miscCol >= 0 ? Math.abs(parseNumeric(r[miscCol])) : 0;
    const comm = commCol >= 0 ? Math.abs(parseNumeric(r[commCol])) : 0;
    const fee = Number((misc + comm).toFixed(2));
    if (fee <= 0) continue;

    entries.push({
      executedAt: dt,
      description: (r[descCol] ?? "").toUpperCase(),
      fee,
      used: false,
    });
  }

  return entries;
}

function findTradeSection(rows: string[][]): {
  sectionFound: "Account Trade History" | "Filled Orders";
  headerIdx: number;
} {
  const sectionCandidates: ("Account Trade History" | "Filled Orders")[] = [
    "Account Trade History",
    "Filled Orders",
  ];

  for (const candidate of sectionCandidates) {
    const labelIdx = rows.findIndex((r) =>
      r.some((c) => c.toUpperCase() === candidate.toUpperCase())
    );
    if (labelIdx !== -1) {
      for (let i = labelIdx + 1; i < Math.min(labelIdx + 5, rows.length); i++) {
        const upper = rows[i].map((c) => c.toUpperCase());
        if (upper.includes("SIDE") && upper.includes("SYMBOL")) {
          return { sectionFound: candidate, headerIdx: i };
        }
      }
    }
  }

  // Fallback: direct header row without section title
  const directIdx = rows.findIndex((r) => {
    const upper = r.map((c) => c.toUpperCase());
    return (
      upper.includes("EXEC TIME") &&
      upper.includes("SIDE") &&
      upper.includes("SYMBOL") &&
      upper.includes("PRICE")
    );
  });
  if (directIdx !== -1) {
    return { sectionFound: "Filled Orders", headerIdx: directIdx };
  }

  throw new Error(
    "Could not find 'Account Trade History' or 'Filled Orders' section in CSV."
  );
}

export function parseThinkorswimCsv(
  rawCsv: string,
  accountId: string
): ThinkorswimParseResult {
  const rows = parseCsvRows(rawCsv);
  if (rows.length < 2) {
    throw new Error("CSV file is empty or unreadable.");
  }

  const { sectionFound, headerIdx } = findTradeSection(rows);
  const headers = rows[headerIdx].map((h) => h.toUpperCase());

  const col = (name: string) => headers.indexOf(name);
  const execTimeCol =
    col("EXEC TIME") !== -1 ? col("EXEC TIME") : col("TIME PLACED");
  const spreadCol = col("SPREAD");
  const sideCol = col("SIDE");
  const qtyCol = col("QTY");
  const posEffectCol = col("POS EFFECT");
  const symbolCol = col("SYMBOL");
  const expCol = col("EXP");
  const strikeCol = col("STRIKE");
  const typeCol = col("TYPE");
  const priceCol = col("PRICE");

  if (execTimeCol === -1 || sideCol === -1 || qtyCol === -1 || symbolCol === -1 || priceCol === -1) {
    throw new Error(
      "Missing required columns (Exec Time, Side, Qty, Symbol, Price) in CSV."
    );
  }

  const cashCommissions = extractCashBalanceCommissions(rows);
  const fills: NormalizedFill[] = [];
  const seenFillKeys = new Map<string, number>();

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i];
    if (isRowBlank(r)) break;

    const rawTime = r[execTimeCol] ?? "";
    const executedAt = parseTosDateTime(rawTime);
    if (!executedAt) continue;

    const rawSide = (r[sideCol] ?? "").toUpperCase();
    if (rawSide !== "BUY" && rawSide !== "SELL") continue;

    const quantity = Math.abs(parseNumeric(r[qtyCol]));
    const price = Math.abs(parseNumeric(r[priceCol]));
    if (quantity <= 0) continue;

    const underlying = (r[symbolCol] ?? "").toUpperCase().trim();
    if (!underlying) continue;

    const rawType = (typeCol >= 0 ? r[typeCol] : "").toUpperCase();
    const rawExp = expCol >= 0 ? r[expCol] ?? "" : "";
    const rawStrike = strikeCol >= 0 ? r[strikeCol] ?? "" : "";
    const spread = (spreadCol >= 0 ? r[spreadCol] : "STOCK").toUpperCase();

    const isOption =
      rawType === "CALL" ||
      rawType === "PUT" ||
      (Boolean(rawExp) && Boolean(rawStrike));

    let assetType: AssetType = "STOCK";
    let multiplier = 1;
    let instrumentKey = underlying;
    let displaySymbol = underlying;

    if (isOption) {
      assetType = "OPTION";
      multiplier = 100;
      const optChar = rawType === "PUT" ? "P" : "C";
      const parsedExp = parseOptionExpiration(rawExp);
      const strikeNum = parseNumeric(rawStrike);
      const strikeStr = Number.isInteger(strikeNum)
        ? String(strikeNum)
        : String(strikeNum);

      const expIso = parsedExp?.isoDate ?? rawExp.replace(/\s+/g, "-");
      const expCompact = parsedExp?.compact ?? rawExp.replace(/\s+/g, "");
      instrumentKey = `${underlying}_${expIso}_${strikeStr}${optChar}`;
      displaySymbol = `${underlying} ${expCompact} ${strikeStr}${optChar}`;
    }

    const rawPosEffect = (posEffectCol >= 0 ? r[posEffectCol] : "").toUpperCase();
    const posEffect: NormalizedFill["posEffect"] =
      rawPosEffect === "TO OPEN"
        ? "TO OPEN"
        : rawPosEffect === "TO CLOSE"
        ? "TO CLOSE"
        : "UNKNOWN";

    // Match commission from Cash Balance if available
    let commission = 0;
    const execMs = new Date(executedAt).getTime();
    const matchedComm = cashCommissions.find(
      (c) =>
        !c.used &&
        Math.abs(new Date(c.executedAt).getTime() - execMs) <= 2000 &&
        c.description.includes(underlying)
    );
    if (matchedComm) {
      matchedComm.used = true;
      commission = matchedComm.fee;
    }

    const baseKey = `${accountId}|${instrumentKey}|${executedAt}|${rawSide}|${quantity}|${price}`;
    const seq = seenFillKeys.get(baseKey) ?? 0;
    seenFillKeys.set(baseKey, seq + 1);

    fills.push({
      executedAt,
      side: rawSide,
      quantity,
      price,
      commission,
      posEffect,
      assetType,
      multiplier,
      underlying,
      instrumentKey,
      displaySymbol,
      spread,
      fillHash: sha256(`${baseKey}|${seq}`),
      sourceOrder: i,
    });
  }

  // Sort deterministically: executedAt ASC, TO OPEN before TO CLOSE, then CSV order
  fills.sort((a, b) => {
    const timeCmp = a.executedAt.localeCompare(b.executedAt);
    if (timeCmp !== 0) return timeCmp;
    if (a.posEffect !== b.posEffect) {
      if (a.posEffect === "TO OPEN") return -1;
      if (b.posEffect === "TO OPEN") return 1;
    }
    return a.sourceOrder - b.sourceOrder;
  });

  // Flat-to-Flat grouping per instrumentKey
  interface OpenAccumulator {
    instrumentKey: string;
    symbol: string;
    assetType: AssetType;
    side: "LONG" | "SHORT";
    netQty: number;
    openedAt: string;
    buyNotional: number;
    sellNotional: number;
    totalFees: number;
    fills: GroupedTradeFill[];
    warnings: Set<string>;
  }

  const openByInstrument = new Map<string, OpenAccumulator>();
  const closedTrades: ParsedGroupedTrade[] = [];

  const finalizeTrade = (
    acc: OpenAccumulator,
    closedAt: string | null,
    status: "CLOSED" | "OPEN_INCOMPLETE"
  ): ParsedGroupedTrade => {
    const grossPnl =
      status === "CLOSED"
        ? Number((acc.sellNotional - acc.buyNotional).toFixed(2))
        : 0;
    const fees = Number(acc.totalFees.toFixed(2));
    const netPnl = status === "CLOSED" ? calculateNetPnl(grossPnl, fees) : -fees;
    const importHash = sha256(
      `${accountId}|${acc.instrumentKey}|${acc.openedAt}|${closedAt ?? "OPEN"}|${acc.fills
        .map((f) => f.fillHash)
        .join(",")}`
    );

    return {
      importHash,
      instrumentKey: acc.instrumentKey,
      symbol: acc.symbol,
      assetType: acc.assetType,
      side: acc.side,
      openedAt: acc.openedAt,
      closedAt,
      grossPnl,
      fees,
      netPnl,
      status,
      warnings: Array.from(acc.warnings),
      fills: acc.fills,
    };
  };

  for (const fill of fills) {
    let remainingQty = fill.quantity;
    let remainingComm = fill.commission;

    while (remainingQty > 0) {
      let acc = openByInstrument.get(fill.instrumentKey);
      const signedDelta = fill.side === "BUY" ? remainingQty : -remainingQty;

      if (!acc) {
        acc = {
          instrumentKey: fill.instrumentKey,
          symbol: fill.displaySymbol,
          assetType: fill.assetType,
          side: fill.side === "BUY" ? "LONG" : "SHORT",
          netQty: 0,
          openedAt: fill.executedAt,
          buyNotional: 0,
          sellNotional: 0,
          totalFees: 0,
          fills: [],
          warnings: new Set<string>(),
        };
        if (fill.spread && fill.spread !== "STOCK" && fill.spread !== "SINGLE") {
          acc.warnings.add(`Multi-leg spread (${fill.spread}) grouped by leg`);
        }
        openByInstrument.set(fill.instrumentKey, acc);
      }

      const prevNet = acc.netQty;
      const nextNet = prevNet + signedDelta;

      // Check for zero-crossing flip (e.g. +2 -> -3)
      const crossesZero =
        (prevNet > 0 && nextNet < 0) || (prevNet < 0 && nextNet > 0);

      const sliceQty = crossesZero ? Math.abs(prevNet) : remainingQty;
      const sliceComm = crossesZero
        ? Number(((remainingComm * sliceQty) / remainingQty).toFixed(2))
        : remainingComm;

      const sliceNotional = sliceQty * fill.price * fill.multiplier;
      if (fill.side === "BUY") {
        acc.buyNotional += sliceNotional;
        acc.netQty = Number((acc.netQty + sliceQty).toFixed(6));
      } else {
        acc.sellNotional += sliceNotional;
        acc.netQty = Number((acc.netQty - sliceQty).toFixed(6));
      }
      acc.totalFees += sliceComm;

      acc.fills.push({
        executedAt: fill.executedAt,
        side: fill.side,
        quantity: sliceQty,
        price: fill.price,
        commission: sliceComm,
        fillHash: crossesZero
          ? sha256(`${fill.fillHash}|slice|${sliceQty}`)
          : fill.fillHash,
      });

      remainingQty = Number((remainingQty - sliceQty).toFixed(6));
      remainingComm = Number((remainingComm - sliceComm).toFixed(2));

      if (Math.abs(acc.netQty) < 1e-6) {
        closedTrades.push(finalizeTrade(acc, fill.executedAt, "CLOSED"));
        openByInstrument.delete(fill.instrumentKey);
      }
    }
  }

  const incompletePositions: ParsedGroupedTrade[] = [];
  for (const acc of openByInstrument.values()) {
    acc.warnings.add(
      `Open or partial position (net qty ${acc.netQty > 0 ? "+" : ""}${acc.netQty})`
    );
    incompletePositions.push(finalizeTrade(acc, null, "OPEN_INCOMPLETE"));
  }

  return {
    sectionFound,
    totalFills: fills.length,
    closedTrades,
    incompletePositions,
  };
}
