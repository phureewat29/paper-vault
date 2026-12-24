import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { qrOf, sealCodeOps } from "../src/seal-code.ts";
import { DIGITAL_SEAL } from "./samples.ts";

describe("seal code", () => {
  test("puts the Digital seal's text in the smallest QR code that holds it at error correction M", () => {
    assert.equal(qrOf(DIGITAL_SEAL).version, 20);
    assert.equal(qrOf(DIGITAL_SEAL.slice(0, 400)).version, 15);
  });

  test("fills one unit for each dark module and none for a light one, and draws no line", () => {
    const { data, size, ...rest } = qrOf(DIGITAL_SEAL);
    const ops = sealCodeOps({ data, size, ...rest }).map(String);
    const filled = ops
      .filter((op) => op.endsWith(" re"))
      .flatMap((op) => {
        const [x = 0, y = 0, width = 0, height] = op.split(" ").map(Number);
        assert.equal(height, 1);
        return Array.from(
          { length: width },
          (_, at) => `${size - 1 - y},${x + at}`,
        );
      });
    const dark = data.flatMap((modules, row) =>
      modules.flatMap((isDark, column) => (isDark ? [`${row},${column}`] : [])),
    );
    assert.deepEqual(filled, dark);
    assert.equal(ops.at(-1), "f");
    assert.equal(ops.includes("S"), false);
  });
});
