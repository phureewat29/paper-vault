import { asc, eq } from "drizzle-orm";
import { index, sqliteTable, text } from "drizzle-orm/sqlite-core";

import type {
  Actor,
  AgentId,
  Instant,
  IssuanceId,
  PrincipalId,
  Proof,
  SourceDocumentId,
  Statement,
} from "@paper-vault/validators";

import type { Db } from "../database.ts";
import type { Issuance } from "./model.ts";
import { present } from "../database.ts";

export type IssuanceStore = {
  readonly find: (id: IssuanceId) => Issuance | undefined;
  readonly ofPrincipal: (id: PrincipalId) => readonly Issuance[];
  readonly save: (issuance: Issuance) => void;
};

export const issuances = sqliteTable(
  "issuance_issuances",
  {
    id: text().primaryKey().$type<IssuanceId>(),
    principalId: text().notNull().$type<PrincipalId>(),
    agentId: text().notNull().$type<AgentId>(),
    sourceDocumentId: text().notNull().$type<SourceDocumentId>(),
    state: text({ enum: ["prepared", "finalized", "revoked"] }).notNull(),
    issuedAt: text().notNull().$type<Instant>(),
    statement: text({ mode: "json" }).notNull().$type<Statement>(),
    proof: text({ mode: "json" }).$type<Proof>(),
    revokedAt: text().$type<Instant>(),
    revokedBy: text({ mode: "json" }).$type<Actor>(),
    reason: text(),
  },
  (table) => [
    index("issuance_issuances_principal").on(table.principalId, table.issuedAt),
  ],
);

type Row = typeof issuances.$inferSelect;

const corrupt = (row: Row): string =>
  `Issuance ${row.id} is ${row.state} but lacks what that state holds`;

const heldIn = (row: Row) => ({
  id: row.id,
  agentId: row.agentId,
  sourceDocumentId: row.sourceDocumentId,
  statement: row.statement,
});

/** What each state reads from a row, beyond what every state holds. */
const BY_STATE: Readonly<Record<Row["state"], (row: Row) => Issuance>> = {
  prepared: (row) => ({ ...heldIn(row), state: "prepared" }),
  finalized: (row) => ({
    ...heldIn(row),
    state: "finalized",
    proof: present(row.proof, corrupt(row)),
  }),
  revoked: (row) => ({
    ...heldIn(row),
    state: "revoked",
    proof: present(row.proof, corrupt(row)),
    revokedAt: present(row.revokedAt, corrupt(row)),
    revokedBy: present(row.revokedBy, corrupt(row)),
    reason: present(row.reason, corrupt(row)),
  }),
};

const toIssuance = (row: Row): Issuance => BY_STATE[row.state](row);

const toRow = (issuance: Issuance): Row => ({
  id: issuance.id,
  principalId: issuance.statement.principalId,
  agentId: issuance.agentId,
  sourceDocumentId: issuance.sourceDocumentId,
  state: issuance.state,
  issuedAt: issuance.statement.issuedAt,
  statement: issuance.statement,
  proof: issuance.state === "prepared" ? null : issuance.proof,
  revokedAt: issuance.state === "revoked" ? issuance.revokedAt : null,
  revokedBy: issuance.state === "revoked" ? issuance.revokedBy : null,
  reason: issuance.state === "revoked" ? issuance.reason : null,
});

export const issuanceStore = (db: Db): IssuanceStore => ({
  find: (id) => {
    const row = db.select().from(issuances).where(eq(issuances.id, id)).get();
    return row && toIssuance(row);
  },
  ofPrincipal: (principalId) =>
    db
      .select()
      .from(issuances)
      .where(eq(issuances.principalId, principalId))
      .orderBy(asc(issuances.issuedAt))
      .all()
      .map(toIssuance),
  save: (issuance) => {
    const row = toRow(issuance);
    db.insert(issuances)
      .values(row)
      .onConflictDoUpdate({ target: issuances.id, set: row })
      .run();
  },
});
