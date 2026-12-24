import assert from "node:assert/strict";
import { test } from "node:test";

import type { Check } from "@paper-vault/validators";
import {
  DigitalSealMessage,
  Instant,
  KeyId,
  PAPER_CHECKS,
  PDF_CHECKS,
  PublicKey,
  REGISTRY_CHECKS,
} from "@paper-vault/validators";

import type {
  Copy,
  RegistryFacts,
  SealFacts,
} from "../src/verification/model.ts";
import {
  isPdf,
  offlineChecks,
  registryChecks,
  verdictOf,
} from "../src/verification/services.ts";

const issuedAt = Instant.parse("2026-12-16T03:00:00.000Z");
const after = Instant.parse("2026-12-20T00:00:00.000Z");
const vaultKey = PublicKey.parse("A".repeat(44));
const otherKey = PublicKey.parse("B".repeat(44));
const KEY_IDS = new Map([
  [vaultKey, KeyId.parse("2".repeat(64))],
  [otherKey, KeyId.parse("3".repeat(64))],
]);
const keyIdOf = (key: PublicKey): KeyId =>
  KEY_IDS.get(key) ?? assert.fail(`no key id for ${key}`);

const message = DigitalSealMessage.parse({
  issuanceId: `iss_${"1".repeat(32)}`,
  principalName: "Phureewat A",
  kind: "national_id",
  purpose: "bank account",
  issuedAt,
  expiresAt: after,
});
const signature = {
  vaultKey,
  verifies: true,
  unmodified: true,
  coversFile: true,
};
const seal = { message, vaultKey, verifies: true };
const pdf = { kind: "pdf", signature, seal } as const satisfies Copy;
const paper = { kind: "paper", seal } as const satisfies Copy;
const registry: RegistryFacts = {
  vaultKey,
  issuance: { revoked: false, sameBody: true },
};

const failed = (checks: readonly Check[]) =>
  checks.filter((check) => !check.passed).map((check) => check.name);
const verdictAt = (copy: Copy, now = issuedAt) =>
  verdictOf(copy, offlineChecks(copy, now), keyIdOf);

test("a file with no signature fails every check by name, and names no issuance", () => {
  const bare: readonly (readonly [Copy, readonly string[]])[] = [
    [{ kind: "pdf", signature: undefined, seal: undefined }, PDF_CHECKS],
    [{ kind: "paper", seal: undefined }, PAPER_CHECKS],
  ];
  bare.forEach(([copy, names]) => {
    const checks = [
      ...offlineChecks(copy, issuedAt),
      ...registryChecks(copy, { vaultKey, issuance: undefined }),
    ];
    assert.deepEqual(failed(checks), [...names, ...REGISTRY_CHECKS]);
    assert.deepEqual(verdictOf(copy, checks, keyIdOf), {
      valid: false,
      checks,
    });
  });
});

test("a valid copy's verdict says what its seal vouches for, with the key id of the vault that signed it", () => {
  [pdf, paper].forEach((copy) =>
    assert.deepEqual(verdictAt(copy), {
      valid: true,
      issuanceId: message.issuanceId,
      vaultKeyId: keyIdOf(vaultKey),
      digitalSeal: message,
      checks: offlineChecks(copy, issuedAt),
    }),
  );
});

test("a copy whose signature fails names its issuance but no vault key", () => {
  const verdicts = [
    verdictAt({ ...pdf, signature: { ...signature, verifies: false } }),
    verdictAt({ ...paper, seal: { ...seal, verifies: false } }),
  ];
  verdicts.forEach((verdict) => {
    assert.equal(verdict.issuanceId, message.issuanceId);
    assert.equal("vaultKeyId" in verdict, false);
  });
  assert.equal(verdicts.at(1)?.digitalSeal, undefined);
});

test("each check on a PDF fails for its own reason only", () => {
  const checks = (
    changed: Partial<Extract<Copy, { kind: "pdf" }>>,
    now = issuedAt,
  ) => failed(offlineChecks({ ...pdf, ...changed }, now));
  assert.deepEqual(checks({}), []);
  assert.deepEqual(checks({ signature: { ...signature, verifies: false } }), [
    "pdf_signature_valid",
  ]);
  assert.deepEqual(checks({ signature: { ...signature, unmodified: false } }), [
    "file_unmodified",
  ]);
  assert.deepEqual(checks({ signature: { ...signature, coversFile: false } }), [
    "file_unmodified",
  ]);
  assert.deepEqual(checks({ seal: { ...seal, verifies: false } }), [
    "digital_seal_valid",
  ]);
  assert.deepEqual(checks({}, after), ["not_expired"]);
});

test("a photo with a PDF behind it is a PDF, as the readers that would open it see it", () => {
  const photo = new Uint8Array(5000).fill(0xff);
  const pdfHeader = new TextEncoder().encode("%PDF-1.7");
  assert.equal(isPdf(photo), false);
  assert.ok(isPdf(new Uint8Array([...photo, ...pdfHeader])));
});

test("a seal lifted from another vault's copy fails in a PDF this vault signed", () => {
  const lifted = { ...pdf, seal: { ...seal, vaultKey: otherKey } };
  assert.deepEqual(failed(offlineChecks(lifted, issuedAt)), [
    "digital_seal_valid",
  ]);
});

test("each check on paper fails for its own reason only", () => {
  const { expiresAt: _expiresAt, ...lasting } = message;
  const checks = (changed: Partial<SealFacts>, now = issuedAt) =>
    failed(
      offlineChecks({ kind: "paper", seal: { ...seal, ...changed } }, now),
    );
  assert.deepEqual(checks({}), []);
  assert.deepEqual(checks({ verifies: false }), ["digital_seal_valid"]);
  assert.deepEqual(checks({}, after), ["not_expired"]);
  assert.deepEqual(checks({ message: lasting }, after), []);
});

test("each registry check fails for its own reason only", () => {
  const checks = (changed: Partial<RegistryFacts>) =>
    [pdf, paper].map((copy) =>
      failed(registryChecks(copy, { ...registry, ...changed })),
    );
  const both = (...names: readonly string[]) => [names, names];
  assert.deepEqual(checks({}), both());
  assert.deepEqual(
    checks({ vaultKey: otherKey }),
    both("issued_by_this_vault"),
  );
  assert.deepEqual(
    checks({ issuance: undefined }),
    both("recorded", "not_revoked"),
  );
  assert.deepEqual(
    checks({ issuance: { revoked: false, sameBody: false } }),
    both("recorded"),
  );
  assert.deepEqual(
    checks({ issuance: { revoked: true, sameBody: true } }),
    both("not_revoked"),
  );
});
