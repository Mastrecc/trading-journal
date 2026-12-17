import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { accounts } from "@/db/schema";
import { updateAccountSchema } from "@/lib/validations/account";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = await request.json();
    const parsed = updateAccountSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid account payload" },
        { status: 400 }
      );
    }

    const existing = await db
      .select()
      .from(accounts)
      .where(eq(accounts.id, id))
      .limit(1);

    if (existing.length === 0) {
      return NextResponse.json({ error: "Account not found." }, { status: 404 });
    }

    await db
      .update(accounts)
      .set({
        name: parsed.data.name,
        broker: parsed.data.broker,
        accountType: parsed.data.accountType,
        initialBalance: parsed.data.initialBalance,
      })
      .where(eq(accounts.id, id));

    const [updated] = await db
      .select()
      .from(accounts)
      .where(eq(accounts.id, id))
      .limit(1);

    return NextResponse.json({ account: updated });
  } catch (error) {
    console.error("Failed to update account:", error);
    return NextResponse.json(
      { error: "Failed to update account." },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const [{ total }] = await db
      .select({ total: sql<number>`count(*)` })
      .from(accounts);

    if (Number(total) <= 1) {
      return NextResponse.json(
        { error: "Cannot delete the last remaining account." },
        { status: 400 }
      );
    }

    await db.delete(accounts).where(eq(accounts.id, id));
    return NextResponse.json({ deleted: true });
  } catch (error) {
    console.error("Failed to delete account:", error);
    return NextResponse.json(
      { error: "Failed to delete account." },
      { status: 500 }
    );
  }
}
