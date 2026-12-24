import { asc, eq, lt } from "drizzle-orm";
import { primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

import type { Instant, KeyId, Nonce, PublicKey } from "@paper-vault/validators";

import type { Db } from "../database.ts";
import type { AgentKey } from "./model.ts";
import { present } from "../database.ts";

export type AgentKeyStore = {
  readonly save: (agent: AgentKey) => void;
  readonly find: (keyId: KeyId) => AgentKey | undefined;
  readonly all: () => readonly AgentKey[];
};

export type NonceStore = {
  /** Remembers the nonce and answers whether it was new. */
  readonly claim: (keyId: KeyId, nonce: Nonce, expiresAt: Instant) => boolean;
  readonly forgetBefore: (now: Instant) => void;
};

export const agentKeys = sqliteTable("access_agent_keys", {
  keyId: text().primaryKey().$type<KeyId>(),
  name: text().notNull(),
  publicKey: text().notNull().$type<PublicKey>(),
  state: text({ enum: ["registered", "revoked"] }).notNull(),
  registeredAt: text().notNull().$type<Instant>(),
  revokedAt: text().$type<Instant>(),
});

export const nonces = sqliteTable(
  "access_nonces",
  {
    keyId: text().notNull().$type<KeyId>(),
    nonce: text().notNull().$type<Nonce>(),
    expiresAt: text().notNull().$type<Instant>(),
  },
  (table) => [primaryKey({ columns: [table.keyId, table.nonce] })],
);

type AgentRow = typeof agentKeys.$inferSelect;

const toAgent = ({ state, revokedAt, ...keyed }: AgentRow): AgentKey =>
  state === "registered"
    ? { ...keyed, state }
    : {
        ...keyed,
        state,
        revokedAt: present(
          revokedAt,
          `Agent ${keyed.keyId} is revoked without a time`,
        ),
      };

const toAgentRow = (agent: AgentKey): AgentRow => ({
  ...agent,
  revokedAt: agent.state === "revoked" ? agent.revokedAt : null,
});

export const agentKeyStore = (db: Db): AgentKeyStore => ({
  save: (agent) => {
    const row = toAgentRow(agent);
    db.insert(agentKeys)
      .values(row)
      .onConflictDoUpdate({ target: agentKeys.keyId, set: row })
      .run();
  },
  find: (keyId) => {
    const row = db
      .select()
      .from(agentKeys)
      .where(eq(agentKeys.keyId, keyId))
      .get();
    return row && toAgent(row);
  },
  all: () =>
    db
      .select()
      .from(agentKeys)
      .orderBy(asc(agentKeys.registeredAt))
      .all()
      .map(toAgent),
});

export const nonceStore = (db: Db): NonceStore => ({
  claim: (keyId, nonce, expiresAt) =>
    db
      .insert(nonces)
      .values({ keyId, nonce, expiresAt })
      .onConflictDoNothing()
      .run().changes === 1,
  forgetBefore: (now) => {
    db.delete(nonces).where(lt(nonces.expiresAt, now)).run();
  },
});
