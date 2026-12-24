import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PDFDocument } from "@cantoo/pdf-lib";

import { inspect } from "../src/index.ts";
import { card, exifSegment, jpegHeader, sourcePdf } from "./samples.ts";

const png = card(40);
const jpeg = jpegHeader(40, 30, [exifSegment(6)]);
const pdf = await sourcePdf([{ size: [300, 400], rotate: 0 }]);
const garbage = Uint8Array.from(
  { length: 2048 },
  (_, index) => (index * 31) % 256,
);

const encrypted = async (): Promise<Uint8Array> => {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  doc.encrypt({ userPassword: "user", ownerPassword: "owner" });
  return doc.save();
};

const pageless = async (): Promise<Uint8Array> => {
  const doc = await PDFDocument.create({ updateMetadata: false });
  return doc.save({ addDefaultPage: false });
};

const unreadable = { condition: "unreadable" };

describe("inspect", () => {
  test("reads what composeBody can embed", async () => {
    assert.deepEqual(await inspect("png", png), { condition: "readable" });
    assert.deepEqual(await inspect("pdf", pdf), { condition: "readable" });
    assert.deepEqual(await inspect("jpeg", jpeg), { condition: "readable" });
  });

  test("tells an encrypted PDF apart", async () => {
    assert.deepEqual(await inspect("pdf", await encrypted()), {
      condition: "encrypted",
    });
  });

  test("reads a PDF whose first page is blank", async () => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    doc.addPage([300, 400]);
    assert.deepEqual(await inspect("pdf", await doc.save()), {
      condition: "readable",
    });
  });

  test("calls a PDF without pages unreadable", async () => {
    assert.deepEqual(await inspect("pdf", await pageless()), unreadable);
  });

  test("calls anything else unreadable, and never throws", async () => {
    const formats = ["png", "jpeg", "pdf"] as const;
    const contents = [
      new Uint8Array(),
      garbage,
      pdf.subarray(0, pdf.length / 2),
    ];
    await Promise.all(
      formats.flatMap((format) =>
        contents.map(async (content) =>
          assert.deepEqual(await inspect(format, content), unreadable),
        ),
      ),
    );
    assert.deepEqual(await inspect("jpeg", png), unreadable);
    assert.deepEqual(await inspect("png", jpeg), unreadable);
    assert.deepEqual(await inspect("pdf", png), unreadable);
  });
});
