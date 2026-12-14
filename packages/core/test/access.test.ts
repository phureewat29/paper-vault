import assert from "node:assert/strict";
import { test } from "node:test";

import { err } from "@paper-vault/core/result";
import {
  AgentId,
  Instant,
  KeyId,
  PrincipalId,
  PublicKey,
} from "@paper-vault/validators";

import type { Registered } from "../src/access/model.ts";
import {
  checkRequest,
  decideRegister,
  decideRevoke,
  decideSetGrant,
  holds,
  nonceExpiry,
} from "../src/access/services.ts";

const now = Instant.parse("2026-12-16T03:00:00.000Z");
const at = (seconds: number) =>
  Instant.parse(new Date(Date.parse(now) + seconds * 1000).toISOString());

const agent: Registered = {
  state: "registered",
  id: AgentId.parse(`agt_${"a".repeat(32)}`),
  name: "assistant",
  publicKey: PublicKey.parse("A".repeat(43)),
  keyId: KeyId.parse("1".repeat(64)),
  registeredAt: now,
};
const revoked = { ...agent, state: "revoked", revokedAt: now } as const;
const principalId = PrincipalId.parse(`prn_${"b".repeat(32)}`);
const grant = {
  agentId: agent.id,
  principalId,
  capabilities: ["deposit", "certify"],
} as const;

test("a key is registered once and an agent revoked once", () => {
  assert.equal(decideRegister(undefined, agent).ok, true);
  assert.deepEqual(
    decideRegister(revoked, agent),
    err({ kind: "key_already_registered" }),
  );
  assert.equal(decideRevoke(agent, now).ok, true);
  assert.deepEqual(decideRevoke(revoked, now), err({ kind: "not_registered" }));
  assert.deepEqual(
    decideRevoke(undefined, now),
    err({ kind: "not_registered" }),
  );
});

test("a request is accepted from a registered key, inside the window, with a valid signature", () => {
  const facts = {
    timestamp: now,
    now,
    requestWindowMs: 300_000,
    signatureVerifies: () => true,
  };

  assert.equal(checkRequest(agent, facts).ok, true);
  assert.equal(checkRequest(agent, { ...facts, timestamp: at(-300) }).ok, true);
  assert.equal(checkRequest(agent, { ...facts, timestamp: at(300) }).ok, true);
  assert.deepEqual(
    checkRequest(undefined, facts),
    err({ kind: "unknown_key" }),
  );
  assert.deepEqual(
    checkRequest(revoked, facts),
    err({ kind: "agent_revoked" }),
  );
  assert.deepEqual(
    checkRequest(agent, { ...facts, timestamp: at(-301) }),
    err({ kind: "stale_request" }),
  );
  assert.deepEqual(
    checkRequest(agent, { ...facts, timestamp: at(301) }),
    err({ kind: "stale_request" }),
  );
  assert.deepEqual(
    checkRequest(agent, { ...facts, signatureVerifies: () => false }),
    err({ kind: "signature_invalid" }),
  );
  assert.equal(nonceExpiry(now, 300_000), at(300));
});

test("an agent holds a capability only while registered and granted it", () => {
  assert.equal(holds(agent, grant, "certify"), true);
  assert.equal(holds(agent, grant, "any"), true);
  assert.equal(holds(agent, grant, "export"), false);
  assert.equal(holds(agent, undefined, "any"), false);
  assert.equal(holds(revoked, grant, "certify"), false);
  assert.equal(holds(undefined, grant, "certify"), false);
});

test("a grant needs a registered agent and a principal, and keeps each capability once", () => {
  const asked = {
    ...grant,
    capabilities: ["export", "deposit", "export"],
  } as const;
  const set = decideSetGrant(agent, true, asked);
  assert.ok(set.ok);
  assert.deepEqual(set.value.capabilities, ["deposit", "export"]);
  assert.deepEqual(
    decideSetGrant(revoked, true, grant),
    err({ kind: "agent_not_registered" }),
  );
  assert.deepEqual(
    decideSetGrant(agent, false, grant),
    err({ kind: "principal_not_found" }),
  );
});
