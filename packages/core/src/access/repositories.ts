import { and, asc, eq, lt } from "drizzle-orm";
import { primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

import type {
  AgentId,
  Capability,
  Instant,
  KeyId,
  Nonce,
  PrincipalId,
  PublicKey,
} from "@paper-vault/validators";

import type { Db } from "../database.ts";
import type { Agent, Grant } from "./model.ts";
import { present } from "../database.ts";

export type AgentStore = {
  readonly save: (agent: Agent) => void;
  readonly find: (id: AgentId) => Agent | undefined;
  readonly ofKey: (keyId: KeyId) => Agent | undefined;
  readonly all: () => readonly Agent[];
};

export type GrantStore = {
  readonly find: (
    agentId: AgentId,
    principalId: PrincipalId,
  ) => Grant | undefined;
  readonly ofAgent: (agentId: AgentId) => readonly Grant[];
  /** Puts the Grant in place of the old one. An empty set removes it. */
  readonly replace: (grant: Grant) => void;
};

export type NonceStore = {
  /** Remembers the nonce and answers whether it was new. */
  readonly claim: (keyId: KeyId, nonce: Nonce, expiresAt: Instant) => boolean;
  readonly forgetBefore: (now: Instant) => void;
};

export const agents = sqliteTable("access_agents", {
  id: text().primaryKey().$type<AgentId>(),
  name: text().notNull(),
  publicKey: text().notNull().$type<PublicKey>(),
  keyId: text().notNull().unique().$type<KeyId>(),
  state: text({ enum: ["registered", "revoked"] }).notNull(),
  registeredAt: text().notNull().$type<Instant>(),
  revokedAt: text().$type<Instant>(),
});

export const grants = sqliteTable(
  "access_grants",
  {
    agentId: text().notNull().$type<AgentId>(),
    principalId: text().notNull().$type<PrincipalId>(),
    capabilities: text({ mode: "json" })
      .notNull()
      .$type<readonly Capability[]>(),
  },
  (table) => [primaryKey({ columns: [table.agentId, table.principalId] })],
);

export const nonces = sqliteTable(
  "access_nonces",
  {
    keyId: text().notNull().$type<KeyId>(),
    nonce: text().notNull().$type<Nonce>(),
    expiresAt: text().notNull().$type<Instant>(),
  },
  (table) => [primaryKey({ columns: [table.keyId, table.nonce] })],
);

type AgentRow = typeof agents.$inferSelect;

const toAgent = ({ state, revokedAt, ...named }: AgentRow): Agent =>
  state === "registered"
    ? { ...named, state }
    : {
        ...named,
        state,
        revokedAt: present(
          revokedAt,
          `Agent ${named.id} is revoked without a time`,
        ),
      };

const toAgentRow = (agent: Agent): AgentRow => ({
  ...agent,
  revokedAt: agent.state === "revoked" ? agent.revokedAt : null,
});

export const agentStore = (db: Db): AgentStore => ({
  save: (agent) => {
    const row = toAgentRow(agent);
    db.insert(agents)
      .values(row)
      .onConflictDoUpdate({ target: agents.id, set: row })
      .run();
  },
  find: (id) => {
    const row = db.select().from(agents).where(eq(agents.id, id)).get();
    return row && toAgent(row);
  },
  ofKey: (keyId) => {
    const row = db.select().from(agents).where(eq(agents.keyId, keyId)).get();
    return row && toAgent(row);
  },
  all: () =>
    db
      .select()
      .from(agents)
      .orderBy(asc(agents.registeredAt))
      .all()
      .map(toAgent),
});

export const grantStore = (db: Db): GrantStore => ({
  find: (agentId, principalId) =>
    db
      .select()
      .from(grants)
      .where(
        and(eq(grants.agentId, agentId), eq(grants.principalId, principalId)),
      )
      .get(),
  ofAgent: (agentId) =>
    db
      .select()
      .from(grants)
      .where(eq(grants.agentId, agentId))
      .orderBy(asc(grants.principalId))
      .all(),
  replace: (grant) => {
    db.delete(grants)
      .where(
        and(
          eq(grants.agentId, grant.agentId),
          eq(grants.principalId, grant.principalId),
        ),
      )
      .run();
    if (grant.capabilities.length > 0) db.insert(grants).values(grant).run();
  },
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
