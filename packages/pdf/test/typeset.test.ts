import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument } from "@cantoo/pdf-lib";

import { typesetter } from "../src/index.ts";

const page = async () => {
  const document = await PDFDocument.create();
  return {
    document,
    page: document.addPage(),
    setter: await typesetter(document),
  };
};

test("a Thai tone mark sits on its consonant and adds no width", async () => {
  const { setter } = await page();
  assert.equal(setter.widthOf("ก่", 12), setter.widthOf("ก", 12));
  assert.ok(setter.widthOf("กก", 12) > setter.widthOf("ก", 12));
  assert.equal(
    Math.round(setter.widthOf("paper-vault", 20)),
    Math.round(2 * setter.widthOf("paper-vault", 10)),
  );
});

test("each glyph is drawn once, so a page of text stays small", async () => {
  const { document, page: first, setter } = await page();
  setter.line(first, "กก ก", 12, 40, 700);
  assert.equal(first.node.normalizedEntries().XObject.keys().length, 1);

  const lines = Array.from(
    { length: 60 },
    (_, at) => `${String(at)} สำเนาถูกต้อง certified copy of the ID card`,
  );
  lines.forEach((line, at) => setter.line(first, line, 9, 40, 680 - at * 11));
  const second = document.addPage();
  lines.forEach((line, at) =>
    setter.line(second, line, 9, 40, 800 - at * 11, [0.8, 0.2, 0.2]),
  );
  const bytes = await document.save();
  assert.ok(bytes.length < 80_000, `${String(bytes.length)} bytes`);
});
