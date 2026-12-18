import assert from "node:assert/strict";
import { test } from "node:test";

import type { EmbeddedProof } from "@paper-vault/validators";
import {
  DigitalSeal,
  DigitalSealMessage,
  EmbeddedProof as EmbeddedProofSchema,
  Hash,
  Instant,
  KeyId,
  PublicKey,
} from "@paper-vault/validators";

import type {
  FileFacts,
  PaperFacts,
  PaperRegistryFacts,
  RegistryFacts,
} from "../src/verification/model.ts";
import {
  offlineChecks,
  paperChecks,
  paperRegistryChecks,
  paperVerdictOf,
  registryChecks,
  verdictOf,
} from "../src/verification/services.ts";

const hex = (digit: string) => digit.repeat(64);
const issuedAt = Instant.parse("2026-12-16T03:00:00.000Z");
const before = Instant.parse("2026-12-01T00:00:00.000Z");
const after = Instant.parse("2026-12-20T00:00:00.000Z");

const embedded: EmbeddedProof = EmbeddedProofSchema.parse({
  statement: {
    v: 1,
    issuanceId: `iss_${"1".repeat(32)}`,
    vaultKeyId: hex("2"),
    signerKeyId: hex("3"),
    principalId: `prn_${"4".repeat(32)}`,
    sourceDocumentHash: hex("5"),
    overlayLines: ["Certified true copy"],
    purpose: "bank account",
    issuedAt,
    expiresAt: after,
    body: { hash: hex("6"), sizeBytes: 1000, pageCount: 1 },
  },
  proof: {
    v: 1,
    signerKey: "A".repeat(43),
    attestation: "B".repeat(86),
    vaultKey: "C".repeat(43),
    anchor: { index: 7, entryHash: hex("7") },
    countersignature: "D".repeat(86),
  },
});

const file: FileFacts = {
  embedded,
  bodyHash: Hash.parse(hex("6")),
  embedsToTheFile: true,
  signerKeyId: KeyId.parse(hex("3")),
  vaultKeyId: KeyId.parse(hex("2")),
  attestationVerifies: true,
  countersignatureVerifies: true,
};
const registry: RegistryFacts = {
  vaultKey: PublicKey.parse("C".repeat(43)),
  signer: { registeredAt: before, revokedAt: undefined },
  issuance: { statementHash: Hash.parse(hex("8")), revoked: false },
  statementHash: Hash.parse(hex("8")),
  anchorEntry: {
    hash: Hash.parse(hex("7")),
    type: "IssuanceFinalized",
    issuanceId: embedded.statement.issuanceId,
  },
};

const failed = (checks: ReturnType<typeof offlineChecks>) =>
  checks.filter((check) => !check.passed).map((check) => check.name);

test("a file with no readable proof fails every check by name, and names no issuance", () => {
  const verdict = verdictOf(
    [
      ...offlineChecks(undefined, issuedAt),
      ...registryChecks(undefined, undefined),
    ],
    undefined,
  );
  assert.equal(verdict.valid, false);
  assert.equal("issuanceId" in verdict, false);
  assert.equal(verdict.checks.length, 10);
  assert.equal(
    verdict.checks.every((check) => !check.passed),
    true,
  );
});

test("a verdict names the issuance the proof names, whether or not every check passes", () => {
  assert.deepEqual(
    [true, false].map(
      (attestationVerifies) =>
        verdictOf(offlineChecks({ ...file, attestationVerifies }, issuedAt), {
          ...file,
          attestationVerifies,
        }).issuanceId,
    ),
    [embedded.statement.issuanceId, embedded.statement.issuanceId],
  );
});

test("a verdict names the vault key only when its countersignature verifies for the statement", () => {
  const keyOf = (changed: Partial<FileFacts>) =>
    verdictOf(offlineChecks({ ...file, ...changed }, issuedAt), {
      ...file,
      ...changed,
    }).vaultKeyId;
  assert.deepEqual(
    [
      keyOf({}),
      keyOf({ countersignatureVerifies: false }),
      keyOf({ vaultKeyId: KeyId.parse(hex("9")) }),
    ],
    [hex("2"), undefined, undefined],
  );
});

test("each offline check fails for its own reason only", () => {
  const checks = (changed: Partial<FileFacts>, now = issuedAt) =>
    failed(offlineChecks({ ...file, ...changed }, now));
  assert.deepEqual(checks({}), []);
  assert.deepEqual(checks({ embedsToTheFile: false }), ["file_unmodified"]);
  assert.deepEqual(checks({ bodyHash: Hash.parse(hex("9")) }), [
    "file_unmodified",
  ]);
  assert.deepEqual(checks({ attestationVerifies: false }), [
    "attestation_valid",
  ]);
  assert.deepEqual(checks({ signerKeyId: KeyId.parse(hex("9")) }), [
    "attestation_valid",
  ]);
  assert.deepEqual(checks({ vaultKeyId: KeyId.parse(hex("9")) }), [
    "countersignature_valid",
  ]);
  assert.deepEqual(checks({}, after), ["not_expired"]);
});

test("each registry check fails for its own reason only", () => {
  const checks = (changed: Partial<RegistryFacts>) =>
    failed(registryChecks(embedded, { ...registry, ...changed }));

  assert.deepEqual(checks({}), []);
  assert.deepEqual(checks({ vaultKey: PublicKey.parse("E".repeat(43)) }), [
    "issued_by_this_vault",
  ]);
  assert.deepEqual(checks({ signer: undefined }), ["signer_registered"]);
  assert.deepEqual(
    checks({ signer: { registeredAt: after, revokedAt: undefined } }),
    ["signer_registered"],
  );
  assert.deepEqual(
    checks({ signer: { registeredAt: before, revokedAt: before } }),
    ["signer_registered"],
  );
  assert.deepEqual(
    checks({ signer: { registeredAt: before, revokedAt: after } }),
    [],
  );
  assert.deepEqual(checks({ issuance: undefined }), [
    "recorded",
    "not_revoked",
  ]);
  assert.deepEqual(
    checks({
      issuance: { statementHash: Hash.parse(hex("9")), revoked: false },
    }),
    ["recorded"],
  );
  assert.deepEqual(
    checks({
      issuance: { statementHash: Hash.parse(hex("8")), revoked: true },
    }),
    ["not_revoked"],
  );
  assert.deepEqual(checks({ anchorEntry: undefined }), ["anchored"]);
  assert.deepEqual(
    checks({
      anchorEntry: {
        hash: Hash.parse(hex("7")),
        type: "IssuanceRevoked",
        issuanceId: embedded.statement.issuanceId,
      },
    }),
    ["anchored"],
  );
});

const message = DigitalSealMessage.parse({
  issuanceId: embedded.statement.issuanceId,
  principalName: "Phureewat A",
  kind: "national_id",
  purpose: "bank account",
  issuedAt,
  expiresAt: after,
});
const paper: PaperFacts = {
  digitalSeal: DigitalSeal.parse({
    message,
    vaultKey: "C".repeat(43),
    signature: "E".repeat(86),
  }),
  digitalSealVerifies: true,
  vaultKeyId: KeyId.parse(hex("2")),
};
const paperRegistry: PaperRegistryFacts = {
  vaultKey: PublicKey.parse("C".repeat(43)),
  issuance: { revoked: false },
};

test("a photo with no Digital seal fails every check by name, and names no issuance", () => {
  const verdict = paperVerdictOf(
    [
      ...paperChecks(undefined, issuedAt),
      ...paperRegistryChecks(undefined, undefined),
    ],
    undefined,
  );
  assert.equal(verdict.valid, false);
  assert.deepEqual(failed(verdict.checks), [
    "digital_seal_found",
    "digital_seal_valid",
    "not_expired",
    "issued_by_this_vault",
    "recorded",
    "not_revoked",
  ]);
  assert.equal("issuanceId" in verdict, false);
  assert.equal("digitalSeal" in verdict, false);
});

test("a valid seal's verdict says what it vouches for, with the key id of the vault that signed it", () => {
  const verdict = paperVerdictOf(paperChecks(paper, issuedAt), paper);
  assert.equal(verdict.valid, true);
  assert.equal(verdict.issuanceId, message.issuanceId);
  assert.equal(verdict.vaultKeyId, hex("2"));
  assert.deepEqual(verdict.digitalSeal, message);
});

test("a seal whose signature fails names its issuance but vouches for nothing", () => {
  const forged = { ...paper, digitalSealVerifies: false };
  const verdict = paperVerdictOf(paperChecks(forged, issuedAt), forged);
  assert.equal(verdict.issuanceId, message.issuanceId);
  assert.equal("vaultKeyId" in verdict, false);
  assert.equal("digitalSeal" in verdict, false);
});

test("each paper check fails for its own reason only", () => {
  const checks = (facts: Partial<PaperFacts>, now = issuedAt) =>
    failed(paperChecks({ ...paper, ...facts }, now));
  assert.deepEqual(checks({}), []);
  assert.deepEqual(checks({ digitalSealVerifies: false }), [
    "digital_seal_valid",
  ]);
  assert.deepEqual(checks({}, after), ["not_expired"]);
  assert.deepEqual(
    checks(
      {
        digitalSeal: {
          ...paper.digitalSeal,
          message: { ...message, expiresAt: undefined },
        },
      },
      after,
    ),
    [],
  );
});

test("each of the registry's checks on a seal fails for its own reason only", () => {
  const checks = (changed: Partial<PaperRegistryFacts>) =>
    failed(paperRegistryChecks(paper, { ...paperRegistry, ...changed }));
  assert.deepEqual(checks({}), []);
  assert.deepEqual(checks({ vaultKey: PublicKey.parse("F".repeat(43)) }), [
    "issued_by_this_vault",
  ]);
  assert.deepEqual(checks({ issuance: undefined }), [
    "recorded",
    "not_revoked",
  ]);
  assert.deepEqual(checks({ issuance: { revoked: true } }), ["not_revoked"]);
});
