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

  test("puts the Digital seal's bytes in a version 5 QR code at error correction M", () => {
    const qr = qrOf(DIGITAL_SEAL);
    assert.equal(qr.version, 5);
    assert.equal(qr.size, 37);
    assert.deepEqual(
      qr.data,
      encode([...DIGITAL_SEAL], { ecc: "M", minVersion: 5, border: 0 }).data,
    );
  });

  test("draws the QR code as filled vector rectangles", () => {
    const ops = opsOf();
    assert.ok(ops.filter((op) => op.endsWith(" re")).length > 100);
    assert.equal(ops.at(-1), "f");
  });

  test("draws nothing above its rule", () => {
    const tops = opsOf()
      .filter((op) => op.endsWith(" re") || op.endsWith(" Td"))
      .map((op) => op.split(" ").map(Number))
      .map(([, y = 0, , height = 0]) => y + height);
    assert.ok(Math.max(...tops) < FOOTER_TOP, String(Math.max(...tops)));
  });
});
