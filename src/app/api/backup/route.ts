import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import { NextResponse } from "next/server";
import { sqlite } from "@/db";

export async function GET() {
  const tempDbPath = path.join(
    os.tmpdir(),
    `journal-backup-${crypto.randomUUID()}.db`
  );

  try {
    // Online WAL-safe consistent snapshot of SQLite
    await sqlite.backup(tempDbPath);

    const zip = new AdmZip();
    zip.addLocalFile(tempDbPath, "", "journal.db");

    const uploadsDir = path.join(process.cwd(), "public", "uploads");
    if (fs.existsSync(uploadsDir)) {
      zip.addLocalFolder(uploadsDir, "uploads");
    }

    const zipBuffer = zip.toBuffer();
    const dateStr = new Date().toISOString().slice(0, 10);

    return new NextResponse(new Uint8Array(zipBuffer), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="trading-journal-backup-${dateStr}.zip"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("Backup ZIP generation failed:", error);
    return NextResponse.json(
      { error: "Failed to generate backup archive." },
      { status: 500 }
    );
  } finally {
    await fsp.unlink(tempDbPath).catch(() => {});
  }
}
