import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { qrOf } from "../src/seal-code.ts";
import { watermarkOps } from "../src/watermark.ts";
import { DIGITAL_SEAL } from "./samples.ts";

const A4 = { width: 595.28, height: 841.89 };

describe("watermark", () => {
  test("lies in the exact middle of the sheet and takes 30% of it, however long the seal is", () => {
    [DIGITAL_SEAL, DIGITAL_SEAL.slice(0, 400)].map(qrOf).forEach((qr) => {
      const ops = watermarkOps(qr).map(String);
      const [module = 0, , , , left = 0, bottom = 0] =
        ops[ops.indexOf("/SealCode Do") - 1]?.split(" ").map(Number) ?? [];
      const side = module * qr.size;
      assert.ok(Math.abs(side ** 2 / (A4.width * A4.height) - 0.3) < 1e-3);
      assert.ok(Math.abs(left + side / 2 - A4.width / 2) < 0.01);
      assert.ok(Math.abs(bottom + side / 2 - A4.height / 2) < 0.01);
    });
  });
});
