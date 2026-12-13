import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { attempt, invariant } from "es-toolkit";

import type { UnitOfWork } from "./result.ts";
import { match } from "./result.ts";

export type Db = BetterSQLite3Database;

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));

/**
 * One connection and synchronous work: every statement a store runs inside
 * `work` belongs to this transaction, and nothing else can run between them.
 */
const unitOfWorkOn =
  (sqlite: Database.Database): UnitOfWork =>
  (work) => {
    sqlite.exec("BEGIN IMMEDIATE");
    const [error, result] = attempt(work);
    if (result === null) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
    sqlite.exec(match(result, { ok: () => "COMMIT", err: () => "ROLLBACK" }));
    return result;
  };

/** Opens the vault's database and brings its tables up to date. */
export const openDatabase = (path: string) => {
  const sqlite = new Database(path);
  sqlite.pragma("journal_mode = WAL");
  const db = drizzle({ client: sqlite, casing: "snake_case" });
  migrate(db, { migrationsFolder: MIGRATIONS });
  return {
    db,
    unitOfWork: unitOfWorkOn(sqlite),
    close: () => {
      sqlite.close();
    },
  };
};

/** A column that the row's state says holds a value. A row without it is corrupt. */
export const present = <T>(value: T | null, corrupt: string): T => {
  invariant(value !== null, corrupt);
  return value;
};
