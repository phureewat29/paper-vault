import { asc, desc, eq } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

import type { Hash, Instant, Position } from "@paper-vault/validators";

import type { Db } from "../database.ts";
import type { DomainEvent, Entry } from "./model.ts";

export type LedgerStore = {
  readonly head: () => Position | undefined;
  readonly append: (entry: Entry) => void;
  readonly at: (index: number) => Entry | undefined;
  readonly all: () => readonly Entry[];
  readonly latest: (limit: number) => readonly Entry[];
};

export const entries = sqliteTable("audit_entries", {
  entryIndex: integer().primaryKey(),
  previousHash: text().notNull().$type<Hash>(),
  event: text({ mode: "json" }).notNull().$type<DomainEvent>(),
  recordedAt: text().notNull().$type<Instant>(),
  hash: text().notNull().$type<Hash>(),
});

const toEntry = ({
  entryIndex,
  ...rest
}: typeof entries.$inferSelect): Entry => ({ index: entryIndex, ...rest });

export const ledgerStore = (db: Db): LedgerStore => ({
  head: () => {
    const row = db
      .select({ index: entries.entryIndex, entryHash: entries.hash })
      .from(entries)
      .orderBy(desc(entries.entryIndex))
      .limit(1)
      .get();
    return row;
  },
  append: ({ index, ...rest }) => {
    db.insert(entries)
      .values({ entryIndex: index, ...rest })
      .run();
  },
  at: (index) => {
    const row = db
      .select()
      .from(entries)
      .where(eq(entries.entryIndex, index))
      .get();
    return row && toEntry(row);
  },
  all: () =>
    db
      .select()
      .from(entries)
      .orderBy(asc(entries.entryIndex))
      .all()
      .map(toEntry),
  latest: (limit) =>
    db
      .select()
      .from(entries)
      .orderBy(desc(entries.entryIndex))
      .limit(limit)
      .all()
      .map(toEntry),
});
