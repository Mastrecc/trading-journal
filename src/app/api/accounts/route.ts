import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { asc } from "drizzle-orm";
import { db } from "@/db";
import { accounts } from "@/db/schema";
import { ensureSeeded } from "@/db/seed";
import { createAccountSchema } from "@/lib/validations/account";

export async function GET() {
  try {
    await ensureSeeded();
    const list = await db
      .select()
      .from(accounts)
      .orderBy(asc(accounts.createdAt));
    return NextResponse.json({ accounts: list });
  } catch (error) {
    console.error("Failed to fetch accounts:", error);
    return NextResponse.json(
      { error: "Failed to load accounts." },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const parsed = createAccountSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid account payload" },
        { status: 400 }
      );
    }

    const newAccount = {
      id: `acc_${crypto.randomUUID().slice(0, 8)}`,
      name: parsed.data.name,
      broker: parsed.data.broker,
      accountType: parsed.data.accountType,
      initialBalance: parsed.data.initialBalance,
      createdAt: new Date().toISOString(),
    };

    await db.insert(accounts).values(newAccount);
    return NextResponse.json({ account: newAccount }, { status: 201 });
  } catch (error) {
    console.error("Failed to create account:", error);
    return NextResponse.json(
      { error: "Failed to create account." },
      { status: 500 }
    );
  }
}
