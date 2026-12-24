import type { Actor, Instant } from "@paper-vault/validators";
import { instantOf } from "@paper-vault/validators";

import type { Result } from "../result.ts";
import type {
  AgentKey,
  AgentKeyEvent,
  AuthenticationRejection,
  KeyAlreadyRegistered,
  NotRegistered,
  Registered,
  Revoked,
} from "./model.ts";
import { err, firstBroken, fromNullable, gen, ok, unwrap } from "../result.ts";

export const decideRegister = (
  holderOfKey: AgentKey | undefined,
  agent: Registered,
): Result<Registered, KeyAlreadyRegistered> =>
  holderOfKey === undefined
    ? ok(agent)
    : err({ kind: "key_already_registered" });

export const decideRevoke = (
  agent: AgentKey | undefined,
  now: Instant,
): Result<Revoked, NotRegistered> =>
  agent?.state === "registered"
    ? ok({ ...agent, state: "revoked", revokedAt: now })
    : err({ kind: "not_registered" });

const EVENTS = {
  registered: "AgentKeyRegistered",
  revoked: "AgentKeyRevoked",
} as const;

/** What the Ledger records of an Agent that has just reached its state. */
export const agentKeyEvent = (
  agent: AgentKey,
  actor: Actor,
): AgentKeyEvent => ({
  type: EVENTS[agent.state],
  actor,
  details: { keyId: agent.keyId },
});

/** A timestamp passes when it is no further than the request window from the vault's clock, either way. */
export const checkRequest = (
  agent: AgentKey | undefined,
  facts: {
    readonly timestamp: Instant;
    readonly now: Instant;
    readonly requestWindowMs: number;
    readonly signatureVerifies: (agent: Registered) => boolean;
  },
): Result<Registered, AuthenticationRejection> =>
  gen(function* () {
    const known = yield* unwrap(fromNullable(agent, { kind: "unknown_key" }));
    const registered = yield* unwrap(
      known.state === "registered"
        ? ok(known)
        : err({ kind: "agent_key_revoked" }),
    );
    const driftMs = Math.abs(
      Date.parse(facts.now) - Date.parse(facts.timestamp),
    );
    yield* unwrap(
      firstBroken<AuthenticationRejection>([
        [driftMs > facts.requestWindowMs, { kind: "stale_request" }],
        [!facts.signatureVerifies(registered), { kind: "signature_invalid" }],
      ]),
    );
    return registered;
  });

/** Until when the vault must remember a nonce: past this the timestamp is stale anyway. */
export const nonceExpiry = (
  timestamp: Instant,
  requestWindowMs: number,
): Instant => instantOf(Date.parse(timestamp) + requestWindowMs);
