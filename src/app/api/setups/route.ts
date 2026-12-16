import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { asc } from "drizzle-orm";
import { db } from "@/db";
import { playbookSetups } from "@/db/schema";
import { ensureSeeded } from "@/db/seed";
import { createSetupSchema, parseSetupRules } from "@/lib/validations/setup";

export async function GET() {
  try {
    await ensureSeeded();
    const rows = await db
      .select()
      .from(playbookSetups)
      .orderBy(asc(playbookSetups.name));

    const setups = rows.map((s) => ({
      ...s,
      parsedRules: parseSetupRules(s.rules),
    }));

    return NextResponse.json({ setups });
  } catch (error) {
    console.error("Failed to fetch setups:", error);
    return NextResponse.json(
      { error: "Failed to load playbook setups." },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    await ensureSeeded();
    const body = await request.json();
    const parsed = createSetupSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid setup payload" },
        { status: 400 }
      );
    }

    const data = parsed.data;
    const newSetup = {
      id: `stp_${crypto.randomUUID().slice(0, 12)}`,
      name: data.name,
      description: data.description || null,
      color: data.color,
      targetR: data.targetR ?? null,
      sessionWindow: data.sessionWindow || null,
      rules: data.rules.length > 0 ? JSON.stringify(data.rules) : null,
      createdAt: new Date().toISOString(),
    };

    await db.insert(playbookSetups).values(newSetup);

    return NextResponse.json(
      {
        setup: {
          ...newSetup,
          parsedRules: data.rules,
        },
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("Failed to create setup:", error);
    return NextResponse.json(
      { error: "Failed to create playbook setup." },
      { status: 500 }
    );
  }
}
