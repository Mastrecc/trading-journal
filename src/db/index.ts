import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema";

const DATA_DIR = path.join(process.cwd(), "data");
const DB_PATH = path.join(DATA_DIR, "journal.db");

function createSqliteConnection() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const sqlite = new Database(DB_PATH);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");

  // Idempotent, concurrency-safe migration for account_type column on existing local web SQLite DBs
  try {
    const cols = sqlite.prepare("PRAGMA table_info(accounts)").all() as Array<{
      name: string;
    }>;
    if (cols.length > 0 && !cols.some((c) => c.name === "account_type")) {
      sqlite.exec(
        "ALTER TABLE accounts ADD COLUMN account_type TEXT NOT NULL DEFAULT 'GENERAL'"
      );
    }
  } catch {
    // Ignore duplicate column error if another build worker migrated concurrently
  }

  return sqlite;
}

const globalForDb = globalThis as unknown as {
  __sqlite?: Database.Database;
};

const sqlite = globalForDb.__sqlite ?? createSqliteConnection();
if (process.env.NODE_ENV !== "production") {
  globalForDb.__sqlite = sqlite;
}

export const db = drizzle(sqlite, { schema });
export { sqlite };
