import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PDFHexString } from "@cantoo/pdf-lib";
import { encode } from "uqr";

import { footerLines, footerOps, qrOf } from "../src/footer.ts";
import { FOOTER_TOP } from "../src/layout.ts";
import { DIGITAL_SEAL, statement } from "./samples.ts";

const opsOf = (digitalSeal = DIGITAL_SEAL) =>
  footerOps(
    statement({ expiresAt: "2027-01-31T00:00:00.000Z" }),
    digitalSeal,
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
    ]);
  });

  test("says when there is no expiry", () => {
    assert.equal(footerLines(statement()).at(-1), "Expires   none");
  });

  test("puts the Digital seal's bytes in a version 2 QR code at error correction M", () => {
    const qr = qrOf(DIGITAL_SEAL);
    assert.equal(qr.version, 2);
    assert.equal(qr.size, 25);
    assert.deepEqual(
      qr.data,
      encode([...DIGITAL_SEAL], { ecc: "M", minVersion: 2, border: 0 }).data,
    );
  });

  test("draws the QR code as filled vector rectangles, and no line", () => {
    const ops = opsOf();
    assert.ok(ops.filter((op) => op.endsWith(" re")).length > 50);
    assert.equal(ops.at(-1), "f");
    assert.equal(ops.includes("S"), false);
  });

  test("makes the QR code as tall as the lines, from the first cap top to the last baseline", () => {
    const ops = opsOf();
    const rects = ops
      .filter((op) => op.endsWith(" re"))
      .map((op) => op.split(" ").map(Number));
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
    assert.ok(Math.abs(qrTop - firstBaseline - 0.73 * 4.5) < 1e-6);
    assert.ok(Math.abs(qrBottom - lastBaseline) < 1e-6);
    assert.ok(qrTop < FOOTER_TOP, String(qrTop));
  });
});
