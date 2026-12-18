import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PDFHexString } from "@cantoo/pdf-lib";
import { encode } from "uqr";

import { footerLines, footerOps, footerTopOf, qrOf } from "../src/footer.ts";
import { DIGITAL_SEAL, statement } from "./samples.ts";

const opsOf = () =>
  footerOps(
    statement({ expiresAt: "2027-01-31T00:00:00.000Z" }),
    qrOf(DIGITAL_SEAL),
    (text) => PDFHexString.fromText(text),
  ).map(String);

const rectsOf = (ops: readonly string[]) =>
  ops.filter((op) => op.endsWith(" re")).map((op) => op.split(" ").map(Number));

describe("footer", () => {
  test("holds what a reader needs to verify, one field a line, and never a file name", () => {
    const draft = statement({ expiresAt: "2027-01-31T00:00:00.000Z" });
    assert.deepEqual(footerLines(draft), [
      `Issuance  ${draft.issuanceId}`,
      `Vault     ${draft.vaultKeyId}`,
      `Issued    ${draft.issuedAt}`,
      "Expires   2027-01-31T00:00:00.000Z",
    ]);
  });

  test("says when there is no expiry", () => {
    assert.equal(footerLines(statement()).at(-1), "Expires   none");
  });

  test("puts the Digital seal's bytes in the smallest QR code that holds them at error correction M", () => {
    const qr = qrOf(DIGITAL_SEAL);
    assert.equal(qr.version, 13);
    assert.deepEqual(
      qr.data,
      encode([...DIGITAL_SEAL], { ecc: "M", border: 0 }).data,
    );
    assert.equal(qrOf(DIGITAL_SEAL.subarray(0, 150)).version, 8);
  });

  test("draws the QR code as filled vector rectangles, and no line", () => {
    const ops = opsOf();
    assert.ok(rectsOf(ops).length > 50);
    assert.equal(ops.at(-1), "f");
    assert.equal(ops.includes("S"), false);
  });

  test("stands the QR code on the last line's baseline, 0.8 pt a module, its top the Footer's", () => {
    const ops = opsOf();
    const rects = rectsOf(ops);
    const qr = qrOf(DIGITAL_SEAL);
    const qrTop = Math.max(
      ...rects.map(([, y = 0, , height = 0]) => y + height),
    );
    const qrBottom = Math.min(...rects.map(([, y = 0]) => y));
    const [, firstBaseline = 0] =
      ops
        .find((op) => op.endsWith(" Td"))
        ?.split(" ")
        .map(Number) ?? [];
    const lastBaseline =
      firstBaseline + (footerLines(statement()).length - 1) * -5.6;
    assert.ok(Math.abs(qrBottom - lastBaseline) < 1e-6);
    assert.ok(Math.abs(qrTop - qrBottom - qr.size * 0.8) < 1e-6);
    assert.ok(Math.abs(qrTop - footerTopOf(qr)) < 1e-6);
    assert.ok(qrTop > firstBaseline + 0.73 * 4.5);
  });
});
