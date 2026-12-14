import type { Actor, Capability, Instant, Need } from "@paper-vault/validators";
import { Capability as Capabilities, instantOf } from "@paper-vault/validators";

import type { Result } from "../result.ts";
import type {
  Agent,
  AgentEvent,
  AuthenticationRejection,
  Grant,
  GrantReplaced,
  KeyAlreadyRegistered,
  NotRegistered,
  Registered,
  Revoked,
  SetGrantRejection,
} from "./model.ts";
import {
  err,
  firstBroken,
  fromNullable,
  gen,
  map,
  ok,
  unwrap,
} from "../result.ts";

export const decideRegister = (
  holderOfKey: Agent | undefined,
  agent: Registered,
): Result<Registered, KeyAlreadyRegistered> =>
  holderOfKey === undefined
    ? ok(agent)
    : err({ kind: "key_already_registered" });

export const decideRevoke = (
  agent: Agent | undefined,
  now: Instant,
): Result<Revoked, NotRegistered> =>
  agent?.state === "registered"
    ? ok({ ...agent, state: "revoked", revokedAt: now })
    : err({ kind: "not_registered" });

export const agentRegistered = (
  agent: Registered,
  actor: Actor,
): AgentEvent => ({
  type: "AgentRegistered",
  actor,
  details: { agentId: agent.id, keyId: agent.keyId },
});

export const agentRevoked = (agent: Revoked, actor: Actor): AgentEvent => ({
  type: "AgentRevoked",
  actor,
  details: { agentId: agent.id },
});

const ordered = (capabilities: readonly Capability[]): readonly Capability[] =>
  Capabilities.options.filter((capability) =>
    capabilities.includes(capability),
  );

export const decideSetGrant = (
  agent: Agent | undefined,
  principalExists: boolean,
  grant: Grant,
): Result<Grant, SetGrantRejection> =>
  map(
    firstBroken<SetGrantRejection>([
      [agent?.state !== "registered", { kind: "agent_not_registered" }],
      [!principalExists, { kind: "principal_not_found" }],
    ]),
    () => ({ ...grant, capabilities: ordered(grant.capabilities) }),
  );

export const holds = (
  agent: Agent | undefined,
  grant: Grant | undefined,
  need: Need,
): boolean =>
  agent?.state === "registered" &&
  grant?.capabilities.some(
    (capability) => need === "any" || capability === need,
  ) === true;

export const grantReplaced = (grant: Grant, actor: Actor): GrantReplaced => ({
  type: "GrantReplaced",
  actor,
  details: {
    agentId: grant.agentId,
    principalId: grant.principalId,
    capabilities: grant.capabilities,
  },
});

/** A timestamp passes when it is no further than the request window from the vault's clock, either way. */
export const checkRequest = (
  agent: Agent | undefined,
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
      known.state === "registered" ? ok(known) : err({ kind: "agent_revoked" }),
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
