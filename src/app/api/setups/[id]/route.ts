import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { playbookSetups } from "@/db/schema";
import { parseSetupRules, updateSetupSchema } from "@/lib/validations/setup";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const [existing] = await db
      .select()
      .from(playbookSetups)
      .where(eq(playbookSetups.id, id));

    if (!existing) {
      return NextResponse.json({ error: "Setup not found." }, { status: 404 });
    }

    const body = await request.json();
    const parsed = updateSetupSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid setup update" },
        { status: 400 }
      );
    }

    const data = parsed.data;
    const updates: Partial<typeof playbookSetups.$inferInsert> = {};

    if (data.name !== undefined) updates.name = data.name;
    if (data.description !== undefined)
      updates.description = data.description || null;
    if (data.color !== undefined) updates.color = data.color;
    if (data.targetR !== undefined) updates.targetR = data.targetR ?? null;
    if (data.sessionWindow !== undefined)
      updates.sessionWindow = data.sessionWindow || null;
    if (data.rules !== undefined) {
      updates.rules = data.rules.length > 0 ? JSON.stringify(data.rules) : null;
    }

    if (Object.keys(updates).length > 0) {
      await db
        .update(playbookSetups)
        .set(updates)
        .where(eq(playbookSetups.id, id));
    }

    const [updated] = await db
      .select()
      .from(playbookSetups)
      .where(eq(playbookSetups.id, id));

    return NextResponse.json({
      setup: {
        ...updated,
        parsedRules: parseSetupRules(updated.rules),
      },
    });
  } catch (error) {
    console.error("Failed to update setup:", error);
    return NextResponse.json(
      { error: "Failed to update playbook setup." },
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
    const [existing] = await db
      .select()
      .from(playbookSetups)
      .where(eq(playbookSetups.id, id));

    if (!existing) {
      return NextResponse.json({ error: "Setup not found." }, { status: 404 });
    }

    await db.delete(playbookSetups).where(eq(playbookSetups.id, id));
    return NextResponse.json({ deleted: true, id });
  } catch (error) {
    console.error("Failed to delete setup:", error);
    return NextResponse.json(
      { error: "Failed to delete playbook setup." },
      { status: 500 }
    );
  }
}
