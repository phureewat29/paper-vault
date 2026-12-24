import assert from "node:assert/strict";
import { test } from "node:test";

import { err } from "@paper-vault/core/result";
import { Instant, KeyId, PublicKey } from "@paper-vault/validators";

import type { Registered } from "../src/access/model.ts";
import {
  checkRequest,
  decideRegister,
  decideRevoke,
  nonceExpiry,
} from "../src/access/services.ts";

const now = Instant.parse("2026-12-16T03:00:00.000Z");
const at = (seconds: number) =>
  Instant.parse(new Date(Date.parse(now) + seconds * 1000).toISOString());

const agent: Registered = {
  state: "registered",
  name: "assistant",
  publicKey: PublicKey.parse("A".repeat(43)),
  keyId: KeyId.parse("1".repeat(64)),
  registeredAt: now,
};
const revoked = { ...agent, state: "revoked", revokedAt: now } as const;

test("a key is registered once and revoked once", () => {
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
    err({ kind: "agent_key_revoked" }),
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
