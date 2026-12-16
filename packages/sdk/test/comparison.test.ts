import assert from "node:assert/strict";
import { test } from "node:test";

import type { CertifyRequestInput } from "@paper-vault/validators";
import { KeyId, SourceDocumentId, Statement } from "@paper-vault/validators";

import { differences } from "../src/comparison.ts";

const hex = (digit: string) => digit.repeat(64);
const signature = `hws_${"7".repeat(32)}`;
const known = {
  signerKeyId: KeyId.parse(hex("3")),
  vaultKeyId: KeyId.parse(hex("2")),
};

const statement = (changed: object = {}) =>
  Statement.parse({
    v: 1,
    issuanceId: `iss_${"1".repeat(32)}`,
    vaultKeyId: hex("2"),
    signerKeyId: hex("3"),
    principalId: `prn_${"4".repeat(32)}`,
    sourceDocumentHash: hex("5"),
    overlayLines: ["สำเนาถูกต้อง", "ใช้สำหรับ visa เท่านั้น"],
    handwrittenSignature: { id: signature, hash: hex("8") },
    purpose: "visa",
    issuedAt: "2026-12-16T03:00:00.000Z",
    body: { hash: hex("6"), sizeBytes: 1000, pageCount: 1 },
    ...changed,
  });
const request = (given: object = {}): CertifyRequestInput => ({
  sourceDocumentId: SourceDocumentId.parse(`src_${"9".repeat(32)}`),
  purpose: "visa",
  ...given,
});

test("a statement that says what was asked has no differences", () => {
  assert.deepEqual(differences(request(), statement(), known), []);
  assert.deepEqual(
    differences(
      request({ handwrittenSignature: signature }),
      statement(),
      known,
    ),
    [],
  );
  assert.deepEqual(
    differences(
      request({ handwrittenSignature: "none" }),
      statement({ handwrittenSignature: undefined }),
      known,
    ),
    [],
  );
});

test("every field the agent set, and both keys, are compared", () => {
  assert.deepEqual(
    differences(request({ purpose: "loan" }), statement(), known),
    ["purpose"],
  );
  assert.deepEqual(
    differences(request(), statement({ recipient: "A bank" }), known),
    ["recipient"],
  );
  assert.deepEqual(
    differences(
      request({ expiresAt: "2027-01-01T00:00:00.000Z" }),
      statement(),
      known,
    ),
    ["expiresAt"],
  );
  assert.deepEqual(
    differences(request({ overlayLines: ["Certified"] }), statement(), known),
    ["overlayLines"],
  );
  assert.deepEqual(
    differences(request({ handwrittenSignature: "none" }), statement(), known),
    ["handwrittenSignature"],
  );
  assert.deepEqual(
    differences(
      request(),
      statement({ handwrittenSignature: undefined }),
      known,
    ),
    ["handwrittenSignature"],
  );
  assert.deepEqual(
    differences(
      request(),
      statement({ signerKeyId: hex("a"), vaultKeyId: hex("b") }),
      known,
    ),
    ["signerKeyId", "vaultKeyId"],
  );
});
