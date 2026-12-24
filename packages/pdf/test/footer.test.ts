import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PDFHexString } from "@cantoo/pdf-lib";

import { footerLines, footerOps, footerTopOf } from "../src/footer.ts";
import { qrOf } from "../src/seal-code.ts";
import { DIGITAL_SEAL, statement } from "./samples.ts";

const opsOf = () =>
  footerOps(
    statement({ expiresAt: "2027-01-31T00:00:00.000Z" }),
    qrOf(DIGITAL_SEAL),
    (text) => PDFHexString.fromText(text),
  ).map(String);

describe("footer", () => {
  test("holds what a reader needs to verify, one field a line, and never a file name", () => {
    const draft = statement({ expiresAt: "2027-01-31T00:00:00.000Z" });
    assert.deepEqual(footerLines(draft), [
      `Issuance  ${draft.issuanceId}`,
      `Vault     ${draft.vaultKeyId}`,
      `Issued    ${draft.issuedAt}`,
      "Expires   2027-01-31T00:00:00.000Z",
      "Verify    QR code: JWT, ES256, key in its header. PDF: PAdES. Vault: SHA-256 of that key's SubjectPublicKeyInfo. Watermark: the QR code again.",
    ]);
  });

  test("says when there is no expiry", () => {
    assert.equal(footerLines(statement()).at(3), "Expires   none");
  });

  test("stands the QR code on the last line's baseline, 0.8 pt a module, its top the Footer's", () => {
    const ops = opsOf();
    const qr = qrOf(DIGITAL_SEAL);
    const [module = 0, , , , left = 0, bottom = 0] =
      ops[ops.indexOf("/SealCode Do") - 1]?.split(" ").map(Number) ?? [];
    const [, firstBaseline = 0] =
      ops
        .find((op) => op.endsWith(" Td"))
        ?.split(" ")
        .map(Number) ?? [];
    const lastBaseline =
      firstBaseline + (footerLines(statement()).length - 1) * -5.6;
    const top = bottom + qr.size * module;
    assert.equal(module, 0.8);
    assert.ok(Math.abs(left + qr.size * module - (595.28 - 36)) < 0.01);
    assert.ok(Math.abs(bottom - lastBaseline) < 1e-6);
    assert.ok(Math.abs(top - footerTopOf(qr)) < 1e-6);
    assert.ok(top > firstBaseline + 0.73 * 4.5);
  });
});
