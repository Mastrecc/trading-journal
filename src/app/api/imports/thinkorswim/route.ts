import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { accounts, executionFills, playbookSetups, trades } from "@/db/schema";
import { ensureSeeded } from "@/db/seed";
import { syncDisciplineFlagsForDays } from "@/lib/discipline-store";
import {
  isChartRecapHeaders,
  parseChartRecapCsv,
  type ChartRecapParsedTrade,
} from "@/lib/importers/chartrecap";
import {
  parseCsvRows,
  parseThinkorswimCsv,
  type ParsedGroupedTrade,
} from "@/lib/importers/thinkorswim";
import { getTradeDateKey, inferDteFromSymbol } from "@/lib/metrics";

const MAX_CSV_BYTES = 10 * 1024 * 1024; // 10 MB

type ImportSourceFormat = "THINKORSWIM" | "CHARTRECAP";

function detectCsvFormat(csvText: string): ImportSourceFormat {
  const rows = parseCsvRows(csvText);
  for (const row of rows) {
    const upper = row.map((c) => c.toUpperCase());
    if (
      upper.some(
        (c) => c === "ACCOUNT TRADE HISTORY" || c === "FILLED ORDERS"
      )
    ) {
      return "THINKORSWIM";
    }
    if (
      upper.includes("EXEC TIME") &&
      upper.includes("SIDE") &&
      upper.includes("SYMBOL") &&
      upper.includes("PRICE")
    ) {
      return "THINKORSWIM";
    }
  }

  for (const row of rows.slice(0, 50)) {
    if (isChartRecapHeaders(row)) {
      return "CHARTRECAP";
    }
  }

  throw new Error(
    "Unrecognized CSV format. Expected thinkorswim (Account Trade History / Filled Orders) or ChartRecap / closed-trades CSV."
  );
}

export async function POST(request: Request) {
  try {
    await ensureSeeded();
    const formData = await request.formData();

    const file = formData.get("file");
    const accountId = String(formData.get("accountId") ?? "").trim();
    const mode = String(formData.get("mode") ?? "preview").trim();
    const selectedHashesRaw = formData.get("selectedHashes");

    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "Missing CSV 'file' in form data." },
        { status: 400 }
      );
    }

    if (
      !file.name.toLowerCase().endsWith(".csv") &&
      !file.type.includes("csv") &&
      !file.type.includes("text")
    ) {
      return NextResponse.json(
        { error: "Please upload a valid .csv file." },
        { status: 400 }
      );
    }

    if (file.size <= 0 || file.size > MAX_CSV_BYTES) {
      return NextResponse.json(
        { error: "CSV file must be between 1 byte and 10 MB." },
        { status: 400 }
      );
    }

    if (!accountId) {
      return NextResponse.json(
        { error: "Target accountId is required." },
        { status: 400 }
      );
    }

    const [account] = await db
      .select()
      .from(accounts)
      .where(eq(accounts.id, accountId));

    if (!account) {
      return NextResponse.json(
        { error: "Selected account not found." },
        { status: 404 }
      );
    }

    if (mode !== "preview" && mode !== "commit") {
      return NextResponse.json(
        { error: "Mode must be 'preview' or 'commit'." },
        { status: 400 }
      );
    }

    const csvText = await file.text();
    const sourceFormat = detectCsvFormat(csvText);

    let parsedSectionFound = "";
    let totalFills = 0;
    let closedTrades: (ParsedGroupedTrade | ChartRecapParsedTrade)[] = [];
    let incompletePositions: ParsedGroupedTrade[] = [];

    if (sourceFormat === "THINKORSWIM") {
      const tos = parseThinkorswimCsv(csvText, accountId);
      parsedSectionFound = tos.sectionFound;
      totalFills = tos.totalFills;
      closedTrades = tos.closedTrades;
      incompletePositions = tos.incompletePositions;
    } else {
      const allSetups = await db.select().from(playbookSetups);
      const cr = parseChartRecapCsv(csvText, accountId, allSetups);
      parsedSectionFound = cr.sectionFound;
      totalFills = cr.totalFills;
      closedTrades = cr.closedTrades;
      incompletePositions = [];
    }

    const closedHashes = closedTrades.map((t) => t.importHash);
    const existingRows =
      closedHashes.length > 0
        ? await db
            .select({ importHash: trades.importHash })
            .from(trades)
            .where(
              and(
                eq(trades.accountId, accountId),
                isNotNull(trades.importHash),
                inArray(trades.importHash, closedHashes)
              )
            )
        : [];

    const existingHashSet = new Set(
      existingRows.map((r) => r.importHash).filter(Boolean) as string[]
    );

    if (mode === "preview") {
      const previewClosed = closedTrades.map((t) => ({
        ...t,
        status: existingHashSet.has(t.importHash)
          ? ("DUPLICATE" as const)
          : ("NEW" as const),
      }));

      const previewIncomplete = incompletePositions.map((t) => ({
        ...t,
        status: "OPEN_INCOMPLETE" as const,
      }));

      const newTrades = previewClosed.filter((t) => t.status === "NEW");
      const duplicateTrades = previewClosed.filter(
        (t) => t.status === "DUPLICATE"
      );
      const estimatedNetPnl = Number(
        newTrades.reduce((sum, t) => sum + t.netPnl, 0).toFixed(2)
      );

      return NextResponse.json({
        mode: "preview",
        sourceFormat,
        sectionFound: parsedSectionFound,
        summary: {
          totalFills,
          closedTrades: previewClosed.length,
          newTrades: newTrades.length,
          duplicateTrades: duplicateTrades.length,
          incompletePositions: previewIncomplete.length,
          estimatedNetPnl,
        },
        trades: [...previewClosed, ...previewIncomplete],
      });
    }

    // mode === "commit"
    let selectedSet: Set<string> | null = null;
    if (typeof selectedHashesRaw === "string" && selectedHashesRaw.trim()) {
      try {
        const arr = JSON.parse(selectedHashesRaw);
        if (Array.isArray(arr)) {
          selectedSet = new Set(arr.map(String));
        }
      } catch {
        return NextResponse.json(
          { error: "Invalid selectedHashes JSON." },
          { status: 400 }
        );
      }
    }

    const now = new Date().toISOString();
    const insertedTradeIds: string[] = [];
    const affectedDateKeys: string[] = [];
    let skippedDuplicates = 0;

    db.transaction((tx) => {
      const freshExisting =
        closedHashes.length > 0
          ? tx
              .select({ importHash: trades.importHash })
              .from(trades)
              .where(
                and(
                  eq(trades.accountId, accountId),
                  isNotNull(trades.importHash),
                  inArray(trades.importHash, closedHashes)
                )
              )
              .all()
          : [];

      const txExistingSet = new Set(
        freshExisting.map((r) => r.importHash).filter(Boolean) as string[]
      );

      for (const grouped of closedTrades) {
        if (txExistingSet.has(grouped.importHash)) {
          skippedDuplicates++;
          continue;
        }
        if (selectedSet && !selectedSet.has(grouped.importHash)) {
          continue;
        }

        const isChartRecap = "setupId" in grouped;
        const tradeId = `trd_${crypto.randomUUID().slice(0, 12)}`;
        const inferredContractType =
          grouped.assetType === "STOCK"
            ? ("STOCK" as const)
            : /\bPUT\b|P$/i.test(grouped.symbol)
            ? ("PUT" as const)
            : /\bCALL\b|C$/i.test(grouped.symbol)
            ? ("CALL" as const)
            : null;

        let computedEntryPrice: number | null = isChartRecap
          ? grouped.entryPrice
          : null;
        let computedExitPrice: number | null = isChartRecap
          ? grouped.exitPrice
          : null;
        let computedQty: number | null = isChartRecap ? grouped.quantity : null;

        if (!isChartRecap && grouped.fills.length > 0) {
          const entrySide = grouped.side === "LONG" ? "BUY" : "SELL";
          const entryFills = grouped.fills.filter((f) => f.side === entrySide);
          const exitFills = grouped.fills.filter((f) => f.side !== entrySide);
          const eQty = entryFills.reduce((s, f) => s + f.quantity, 0);
          const xQty = exitFills.reduce((s, f) => s + f.quantity, 0);
          computedQty = eQty > 0 ? eQty : null;
          computedEntryPrice =
            eQty > 0
              ? Number(
                  (
                    entryFills.reduce((s, f) => s + f.price * f.quantity, 0) /
                    eQty
                  ).toFixed(2)
                )
              : null;
          computedExitPrice =
            xQty > 0
              ? Number(
                  (
                    exitFills.reduce((s, f) => s + f.price * f.quantity, 0) /
                    xQty
                  ).toFixed(2)
                )
              : null;
        }

        tx.insert(trades)
          .values({
            id: tradeId,
            accountId,
            setupId: isChartRecap ? grouped.setupId : null,
            symbol: grouped.symbol,
            side: grouped.side,
            contractType: inferredContractType,
            dte:
              inferredContractType === "STOCK"
                ? null
                : inferDteFromSymbol(grouped.symbol, grouped.openedAt),
            openedAt: grouped.openedAt,
            closedAt: grouped.closedAt,
            grossPnl: grouped.grossPnl,
            fees: grouped.fees,
            entryPrice: computedEntryPrice,
            exitPrice: computedExitPrice,
            quantity: computedQty,
            plannedRisk: isChartRecap ? grouped.plannedRisk : null,
            notes: isChartRecap
              ? grouped.notes
              : grouped.warnings.length > 0
              ? `[TOS Import] ${grouped.warnings.join("; ")}`
              : null,
            tags:
              isChartRecap && grouped.tags.length > 0
                ? JSON.stringify(grouped.tags)
                : null,
            mistakes:
              isChartRecap && grouped.mistakes.length > 0
                ? JSON.stringify(grouped.mistakes)
                : null,
            selfSetupGrade: isChartRecap ? grouped.selfSetupGrade : null,
            emotionTag: isChartRecap ? grouped.emotionTag : null,
            importHash: grouped.importHash,
            createdAt: now,
          })
          .run();

        if (grouped.fills.length > 0) {
          tx.insert(executionFills)
            .values(
              grouped.fills.map((f) => ({
                id: `fil_${crypto.randomUUID().slice(0, 12)}`,
                tradeId,
                executedAt: f.executedAt,
                side: f.side,
                quantity: f.quantity,
                price: f.price,
                commission: f.commission,
                fillHash: f.fillHash,
              }))
            )
            .run();
        }

        txExistingSet.add(grouped.importHash);
        insertedTradeIds.push(tradeId);
        affectedDateKeys.push(
          getTradeDateKey({
            openedAt: grouped.openedAt,
            closedAt: grouped.closedAt,
          })
        );
      }
    });

    if (affectedDateKeys.length > 0) {
      syncDisciplineFlagsForDays(accountId, affectedDateKeys);
    }

    return NextResponse.json(
      {
        mode: "commit",
        sourceFormat,
        insertedCount: insertedTradeIds.length,
        skippedDuplicates,
        skippedIncomplete: incompletePositions.length,
        tradeIds: insertedTradeIds,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("CSV import error:", error);
    const message =
      error instanceof Error ? error.message : "Failed to process CSV import.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
