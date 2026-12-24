import assert from "node:assert/strict";
import { test } from "node:test";

import type { Statement } from "@paper-vault/validators";
import {
  Attestation,
  CertifyRequest,
  Countersignature,
  Hash,
  Instant,
  IssuanceId,
  KeyId,
  PrincipalId,
  PublicKey,
  SourceDocumentId,
} from "@paper-vault/validators";

import {
  decideFinalize,
  decideRevoke,
  draftStatement,
  finalized,
  prepared,
  statusOf,
} from "../src/issuance/services.ts";
import { err } from "../src/result.ts";

const hex = (digit: string) => digit.repeat(32);
const sourceDocumentId = SourceDocumentId.parse(`src_${hex("c")}`);
const now = Instant.parse("2026-12-16T03:00:00.000Z");
const later = (minutes: number) =>
  Instant.parse(new Date(Date.parse(now) + minutes * 60_000).toISOString());

const facts = {
  id: IssuanceId.parse(`iss_${hex("1")}`),
  vaultKeyId: KeyId.parse(hex("2").repeat(2)),
  signerKeyId: KeyId.parse(hex("3").repeat(2)),
  principalId: PrincipalId.parse(`prn_${hex("4")}`),
  sourceDocumentHash: Hash.parse(hex("5").repeat(2)),
  handwrittenSignature: undefined,
  defaultCertification: [
    "สำเนาถูกต้อง",
    "ใช้สำหรับ {purpose} เท่านั้น",
    "ยื่นต่อ {recipient} เท่านั้น",
    "ใช้ได้ถึง {expiresAt} น.",
  ],
  timeZone: "Asia/Bangkok",
  now,
};
const request = (given: object) =>
  CertifyRequest.parse({
    sourceDocumentId,
    purpose: "เปิดบัญชี",
    handwrittenSignature: "none",
    ...given,
  });

const bodyHash = Hash.parse(hex("6").repeat(2));
const statementOf = (given: object = {}): Statement => {
  const draft = draftStatement({ ...facts, request: request(given) });
  assert.ok(draft.ok);
  return {
    ...draft.value,
    body: { hash: bodyHash, sizeBytes: 1000, pageCount: 1 },
  };
};
const proof = {
  v: 1 as const,
  signerKey: PublicKey.parse("A".repeat(43)),
  attestation: Attestation.parse("B".repeat(86)),
  vaultKey: PublicKey.parse("C".repeat(43)),
  anchor: { index: 7, entryHash: bodyHash },
  countersignature: Countersignature.parse("D".repeat(86)),
};

test("without overlay lines the default certification names the purpose", () => {
  assert.deepEqual(statementOf().overlayLines, [
    "สำเนาถูกต้อง",
    "ใช้สำหรับ เปิดบัญชี เท่านั้น",
  ]);
  assert.deepEqual(
    statementOf({ purpose: "cost $& $1" }).overlayLines[1],
    "ใช้สำหรับ cost $& $1 เท่านั้น",
  );
  assert.deepEqual(
    statementOf({ overlayLines: ["Certified true copy"] }).overlayLines,
    ["Certified true copy"],
  );
});

test("the default certification names the recipient and the expiry only when given, on the vault's clocks", () => {
  // 17:00 UTC on 31 January is midnight in Bangkok.
  assert.deepEqual(
    statementOf({
      recipient: "ธนาคารกสิกรไทย",
      expiresAt: "2027-01-31T16:59:00.000Z",
    }).overlayLines,
    [
      "สำเนาถูกต้อง",
      "ใช้สำหรับ เปิดบัญชี เท่านั้น",
      "ยื่นต่อ ธนาคารกสิกรไทย เท่านั้น",
      "ใช้ได้ถึง 2027-01-31 23:59 น.",
    ],
  );
  assert.deepEqual(statementOf({ recipient: "Kasikornbank" }).overlayLines, [
    "สำเนาถูกต้อง",
    "ใช้สำหรับ เปิดบัญชี เท่านั้น",
    "ยื่นต่อ Kasikornbank เท่านั้น",
  ]);
  assert.deepEqual(
    statementOf({ expiresAt: "2027-01-31T17:00:00.000Z" }).overlayLines.at(-1),
    "ใช้ได้ถึง 2027-02-01 00:00 น.",
  );
});

test("a slot's name inside the purpose is printed as written", () => {
  assert.deepEqual(
    [
      statementOf({ purpose: "form {recipient} $&" }),
      statementOf({ purpose: "form {recipient} $&", recipient: "Bank" }),
    ].map(({ overlayLines }) => overlayLines[1]),
    Array.from({ length: 2 }, () => "ใช้สำหรับ form {recipient} $& เท่านั้น"),
  );
});

test("a draft is refused when its lines or its expiry break a rule", () => {
  const draft = (given: object, defaults = facts.defaultCertification) =>
    draftStatement({
      ...facts,
      defaultCertification: defaults,
      request: request(given),
    });

  assert.deepEqual(
    draft({ expiresAt: now }),
    err({ kind: "expiry_not_in_future", expiresAt: now, now }),
  );
  assert.equal(draft({ expiresAt: later(1) }).ok, true);
  assert.deepEqual(
    draft(
      {},
      Array.from({ length: 7 }, () => "line"),
    ),
    err({ kind: "too_many_overlay_lines" }),
  );
  assert.deepEqual(
    draft({ purpose: "p".repeat(200) }, ["{purpose} {purpose}"]),
    err({ kind: "overlay_line_too_long" }),
  );
});

test("finalize is for the preparing agent, in the window, with the same body and a valid attestation", () => {
  const issuance = prepared(statementOf(), sourceDocumentId);
  const good = {
    signerKeyId: facts.signerKeyId,
    bodyHash,
    attestationValid: true,
    now: later(10),
    ceremonyWindowMs: 600_000,
  };

  assert.equal(decideFinalize(issuance, good).ok, true);
  assert.deepEqual(
    decideFinalize(issuance, { ...good, signerKeyId: facts.vaultKeyId }),
    err({ kind: "not_the_preparing_agent" }),
  );
  assert.deepEqual(
    decideFinalize(issuance, { ...good, now: later(10.01) }),
    err({ kind: "ceremony_window_passed" }),
  );
  assert.deepEqual(
    decideFinalize(issuance, { ...good, bodyHash: facts.sourceDocumentHash }),
    err({ kind: "body_changed" }),
  );
  assert.deepEqual(
    decideFinalize(issuance, { ...good, bodyHash: undefined }),
    err({ kind: "body_changed" }),
  );
  assert.deepEqual(
    decideFinalize(issuance, { ...good, attestationValid: false }),
    err({ kind: "attestation_invalid" }),
  );
});

test("an issuance is finalized once and revoked once", () => {
  const issuance = prepared(statementOf(), sourceDocumentId);
  const issued = finalized(issuance, proof);
  const good = {
    signerKeyId: facts.signerKeyId,
    bodyHash,
    attestationValid: true,
    now,
    ceremonyWindowMs: 600_000,
  };
  const command = {
    actor: { kind: "operator" } as const,
    reason: "issued in error",
  };

  assert.deepEqual(decideFinalize(issued, good), err({ kind: "not_prepared" }));
  assert.deepEqual(
    decideRevoke(issuance, command, now),
    err({ kind: "not_finalized" }),
  );

  const revoked = decideRevoke(issued, command, later(5));
  assert.ok(revoked.ok);
  assert.equal(revoked.value.state, "revoked");
  assert.equal(revoked.value.revokedAt, later(5));
  assert.deepEqual(
    decideRevoke(revoked.value, command, later(6)),
    err({ kind: "not_finalized" }),
  );
});

test("expired is a status worked out from the clock, not a state", () => {
  const expiring = finalized(
    prepared(statementOf({ expiresAt: later(60) }), sourceDocumentId),
    proof,
  );
  assert.equal(statusOf(expiring, later(59)), "finalized");
  assert.equal(statusOf(expiring, later(60)), "expired");
  assert.equal(
    statusOf(
      prepared(statementOf({ expiresAt: later(60) }), sourceDocumentId),
      later(90),
    ),
    "prepared",
  );
  assert.equal(
    statusOf(
      finalized(prepared(statementOf(), sourceDocumentId), proof),
      later(9999),
    ),
    "finalized",
  );
});
