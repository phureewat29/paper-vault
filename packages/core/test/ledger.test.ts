import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { Hash, Instant, ZERO_HASH } from "@paper-vault/validators";

import type { DomainEvent, Entry, HashEntry } from "../src/audit/model.ts";
import { checkEntries, nextEntry } from "../src/audit/services.ts";
import { err, ok } from "../src/result.ts";

const hashEntry: HashEntry = (content) =>
  Hash.parse(
    createHash("sha256").update(JSON.stringify(content)).digest("hex"),
  );
const at = Instant.parse("2026-12-16T03:00:00.000Z");
const event = (type: string): DomainEvent => ({
  type,
  actor: { kind: "operator" },
  details: {},
});

const ledgerOf = (types: readonly string[]): readonly Entry[] =>
  types.reduce<readonly Entry[]>((entries, type) => {
    const head = entries.at(-1);
    return [
      ...entries,
      nextEntry(
        head && { index: head.index, entryHash: head.hash },
        event(type),
        at,
        hashEntry,
      ),
    ];
  }, []);

test("entries are numbered from zero and each holds the hash before it", () => {
  const [first, second] = ledgerOf(["PrincipalCreated", "AgentRegistered"]);
  assert.equal(first?.index, 0);
  assert.equal(first.previousHash, ZERO_HASH);
  assert.equal(second?.index, 1);
  assert.equal(second.previousHash, first.hash);
});

test("checking a whole ledger gives its head", () => {
  const entries = ledgerOf(["A", "B", "C"]);
  const head = entries.at(-1);
  assert.deepEqual(
    checkEntries(entries, hashEntry),
    ok(head && { index: head.index, entryHash: head.hash }),
  );
  assert.deepEqual(checkEntries([], hashEntry), ok(undefined));
});

test("a changed, removed or reordered entry breaks the ledger where it stands", () => {
  const entries = ledgerOf(["A", "B", "C"]);
  const [first, second, third] = entries;
  assert.ok(first && second && third);

  const changed = [first, { ...second, event: event("X") }, third];
  assert.deepEqual(
    checkEntries(changed, hashEntry),
    err({ kind: "ledger_broken", index: 1 }),
  );
  assert.deepEqual(
    checkEntries([first, third], hashEntry),
    err({ kind: "ledger_broken", index: 2 }),
  );
  assert.deepEqual(
    checkEntries([second, third], hashEntry),
    err({ kind: "ledger_broken", index: 1 }),
  );
});
