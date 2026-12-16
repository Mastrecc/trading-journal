import crypto from "node:crypto";
import { count } from "drizzle-orm";
import { db } from "./index";
import { accounts, playbookSetups } from "./schema";

const DEFAULT_SPY_SETUPS = [
  {
    name: "Liquidity Sweep Reversal",
    description:
      "SPY 1m/5m reversal after sweeping prior high/low with rejection wick",
    color: "#f59e0b",
    targetR: 2.5,
    sessionWindow: "09:30 - 11:30 EST",
    rules: JSON.stringify([
      "Barrido de máximo/mínimo previo con mecha de rechazo",
      "Confirmación de volumen/momentum en 1m",
      "Riesgo definido antes de entrar",
    ]),
  },
  {
    name: "ORB Breakout",
    description:
      "SPY 1m/5m Opening Range Breakout with volume expansion and clear room",
    color: "#38bdf8",
    targetR: 2.0,
    sessionWindow: "09:35 - 11:00 EST",
    rules: JSON.stringify([
      "Ruptura limpia del rango de apertura",
      "Retesteo o expansión de volumen",
      "Espacio libre hacia siguiente nivel",
    ]),
  },
  {
    name: "VWAP Reclaim",
    description:
      "SPY 1m/5m pullback and reclaim of session VWAP with 5m structure aligned",
    color: "#22c55e",
    targetR: 2.0,
    sessionWindow: "10:00 - 15:30 EST",
    rules: JSON.stringify([
      "Recuperación y cierre sobre/bajo VWAP",
      "Estructura alineada en 5m",
      "Stop detrás del swing previo",
    ]),
  },
];

export async function ensureSeeded(): Promise<void> {
  const [{ value: accountCount }] = await db
    .select({ value: count() })
    .from(accounts);

  if (accountCount === 0) {
    const now = new Date().toISOString();
    await db.insert(accounts).values({
      id: "acc_default",
      name: "Main Margin (thinkorswim)",
      broker: "thinkorswim",
      initialBalance: 25000,
      createdAt: now,
    });
  }

  const existingSetups = await db
    .select({ name: playbookSetups.name })
    .from(playbookSetups);

  const existingNames = new Set(
    existingSetups.map((s) => s.name.trim().toLowerCase())
  );

  const missing = DEFAULT_SPY_SETUPS.filter(
    (s) => !existingNames.has(s.name.toLowerCase())
  );

  if (missing.length > 0) {
    const now = new Date().toISOString();
    await db.insert(playbookSetups).values(
      missing.map((s) => ({
        id: crypto.randomUUID(),
        name: s.name,
        description: s.description,
        color: s.color,
        targetR: s.targetR,
        sessionWindow: s.sessionWindow,
        rules: s.rules,
        createdAt: now,
      }))
    );
  }
}

if (
  typeof require !== "undefined" &&
  typeof module !== "undefined" &&
  require.main === module
) {
  ensureSeeded()
    .then(() => {
      console.log("Seeded default account and SPY playbook setups.");
      process.exit(0);
    })
    .catch((err) => {
      console.error("Failed to seed database:", err);
      process.exit(1);
    });
}
