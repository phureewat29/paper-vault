import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { describe, test } from "node:test";
import {
  decodePDFRawStream,
  PDFArray,
  PDFDocument,
  PDFRawStream,
} from "@cantoo/pdf-lib";

import { issueDate } from "../src/compose.ts";
import { composeBody } from "../src/index.ts";
import {
  card,
  DIGITAL_SEAL,
  png,
  sampleCopies,
  scan,
  side,
} from "./samples.ts";

const latin1 = new TextDecoder("latin1");
const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

const copies = await sampleCopies();
const bodies = {
  png: await composeBody(copies.png),
  jpeg: await composeBody(copies.jpeg),
  pdf: await composeBody(copies.pdf),
  sides: await composeBody(copies.sides),
};

const load = (bytes: Uint8Array) =>
  PDFDocument.load(bytes, { updateMetadata: false });

/** What each page draws, in order, as its content stream says it. */
const contentsOf = async (bytes: Uint8Array): Promise<readonly string[]> => {
  const doc = await load(bytes);
  return doc.getPages().map((page) => {
    const contents = page.node.Contents();
    const stream =
      contents instanceof PDFArray
        ? doc.context.lookup(contents.get(0))
        : contents;
    return stream instanceof PDFRawStream
      ? latin1.decode(decodePDFRawStream(stream).decode())
      : "";
  });
};

/** The size the first image on the first page is drawn at, in points. */
const drawn = async (
  source: (typeof copies.png)["source"],
  digitalSeal = copies.png.digitalSeal,
) => {
  const body = await composeBody({ ...copies.png, source, digitalSeal });
  const [written = ""] = await contentsOf(body.bytes);
  const [, width, height] =
    /^([\d.]+) 0 0 ([\d.]+) [\d.]+ [\d.]+ cm$/m.exec(written) ?? [];
  return { width: Number(width), height: Number(height) };
};

describe("composeBody", () => {
  test("puts each page of a scan on its own A4 sheet, and the sides of a card on one", async () => {
    const expected = { png: 1, jpeg: 1, pdf: 3, sides: 1 };
    const formats = ["png", "jpeg", "pdf", "sides"] as const;
    await Promise.all(
      formats.map(async (format) => {
        const doc = await load(bodies[format].bytes);
        assert.equal(bodies[format].pageCount, expected[format]);
        assert.equal(doc.getPageCount(), expected[format]);
        doc.getPages().forEach((page) => {
          assert.deepEqual(page.getSize(), { width: 595.28, height: 841.89 });
          assert.equal(page.getRotation().angle, 0);
        });
      }),
    );
  });

  test("dates the file from the Statement, not the clock", async () => {
    const doc = await load(bodies.png.bytes);
    const issuedAt = new Date("2026-12-16T20:15:30.000Z");
    assert.deepEqual(doc.getCreationDate(), issuedAt);
    assert.deepEqual(doc.getModificationDate(), issuedAt);
    assert.equal(doc.getProducer(), "Paper Vault");
  });

  test("embeds one font, the Footer's monospace, and the overlay as outlines", () => {
    const text = latin1.decode(bodies.pdf.bytes);
    assert.equal(text.match(/\/FontFile2/g)?.length, 1);
    assert.match(text, /\/BaseFont \/JetBrainsMono-Regular/);
    assert.doesNotMatch(text, /Sarabun/);
  });

  test("draws the Watermark on every page, over the copy and under the certification, from the one QR code the Footer shows", async () => {
    const pages = await contentsOf(bodies.pdf.bytes);
    assert.equal(pages.length, 3);
    pages.forEach((page) => {
      const drawnInOrder = [...page.matchAll(/^\/(\w+) (?:Do|gs)$/gm)].map(
        ([, name]) => name,
      );
      assert.deepEqual(drawnInOrder, [
        "Copy1",
        "Faint",
        "SealCode",
        "Overlay",
        "Footer",
      ]);
    });
    const text = latin1.decode(bodies.pdf.bytes);
    assert.equal(text.match(/\/BBox \[ 0 0 97 97 \]/g)?.length, 1);
    assert.match(text, /\/Type \/ExtGState\n\/ca 0\.05/);
  });

  test("points the PDF signature one past the Body's last object, even when a soft mask is added on flush", async () => {
    const translucent = png(30, 20, (x, y) => [200, 40, 40, (x * y) % 256]);
    const body = await composeBody({
      ...copies.png,
      source: [scan("png", translucent)],
    });
    const text = latin1.decode(body.bytes);
    const size = /trailer\n<<\n\/Size (\d+)\n/.exec(text)?.[1];
    assert.match(text, /\/SMask \d+ 0 R/);
    assert.match(text, new RegExp(`/DocMDP ${size} 0 R`));
    assert.match(text, new RegExp(`/V ${size} 0 R`));
    assert.match(text, new RegExp(`\\nxref\\n0 ${size}\\n`));
  });

  test("writes a classic cross-reference table and no document ID", () => {
    const text = latin1.decode(bodies.png.bytes);
    assert.doesNotMatch(text, /\/ObjStm|\/Type \/XRef|\/ID\s*\[/);
    assert.match(text, /\nxref\n0 \d+\n/);
  });

  test("gives byte-identical Bodies across calls and across processes", async () => {
    const again = await sampleCopies();
    const hashes = [
      sha256(bodies.png.bytes),
      sha256(bodies.jpeg.bytes),
      sha256(bodies.pdf.bytes),
      sha256(bodies.sides.bytes),
    ];
    const rehashed = await Promise.all(
      [again.png, again.jpeg, again.pdf, again.sides].map(async (copy) =>
        sha256((await composeBody(copy)).bytes),
      ),
    );
    assert.deepEqual(rehashed, hashes);

    const module = (path: string) =>
      JSON.stringify(new URL(path, import.meta.url).href);
    const script = `
      import { createHash } from "node:crypto";
      import { composeBody } from ${module("../src/index.ts")};
      import { sampleCopies } from ${module("./samples.ts")};
      const copies = await sampleCopies();
      const hashes = await Promise.all(
        [copies.png, copies.jpeg, copies.pdf, copies.sides].map(async (copy) =>
          createHash("sha256").update((await composeBody(copy)).bytes).digest("hex"),
        ),
      );
      console.log(JSON.stringify(hashes));
    `;
    const output = execFileSync(
      process.execPath,
      ["--input-type=module", "--eval", script],
      { encoding: "utf8" },
    );
    assert.deepEqual(JSON.parse(output), hashes);
  });

  test("gives a Side too tall to share a sheet one of its own", async () => {
    const deed = png(24, 36, () => [240, 236, 220]);
    const body = await composeBody({
      ...copies.png,
      source: [side(deed, 240), side(deed, 240)],
    });
    assert.equal(body.pageCount, 2);
  });

  test("draws a Side at its real width and a scan to fill the sheet", async () => {
    const points = (mm: number) => (mm * 72) / 25.4;

    const card320 = await drawn([side(card(320), 85.6)]);
    assert.ok(Math.abs(card320.width - points(85.6)) < 0.01);
    assert.ok(Math.abs(card320.height - points(85.6) * (202 / 320)) < 0.01);

    const filled = await drawn([scan("png", card(320))]);
    assert.ok(Math.abs(filled.width - (595.28 - 72)) < 0.01);
  });

  test("gives a tall scan less height beside a larger Digital seal", async () => {
    const tall = [
      scan(
        "png",
        png(100, 400, () => [250, 250, 250]),
      ),
    ];
    const [besideLong, besideShort] = await Promise.all([
      drawn(tall, DIGITAL_SEAL),
      drawn(tall, DIGITAL_SEAL.slice(0, 400)),
    ]);
    assert.ok(Math.abs(besideLong.height - 698.29) < 0.01);
    assert.ok(
      Math.abs(besideShort.height - (698.29 + 20 * 0.8)) < 0.01,
      "version 15 stands 20 modules of 0.8 pt shorter than version 20",
    );
  });

  test("changes the Body when what goes on the page changes", async () => {
    const [renamed, rezoned, unsigned, resealed] = await Promise.all([
      composeBody({ ...copies.png, principalName: "Malee Sukjai" }),
      composeBody({ ...copies.png, timeZone: "UTC" }),
      composeBody({ ...copies.png, ink: undefined }),
      composeBody({
        ...copies.png,
        digitalSeal: DIGITAL_SEAL.slice(0, 400),
      }),
    ]);
    [renamed, rezoned, unsigned, resealed].forEach((body) =>
      assert.notEqual(sha256(body.bytes), sha256(bodies.png.bytes)),
    );
  });

  test("throws on a source it cannot read", async () => {
    await assert.rejects(
      composeBody({
        ...copies.png,
        source: [scan("png", Uint8Array.of(1, 2, 3))],
      }),
    );
  });
});

describe("issueDate", () => {
  test("writes the issue date on the calendar of the time zone", () => {
    assert.equal(
      issueDate("2026-12-16T20:15:30.123Z", "Asia/Bangkok"),
      "2026-12-17",
    );
    assert.equal(issueDate("2026-12-16T20:15:30.123Z", "UTC"), "2026-12-16");
    assert.equal(
      issueDate("2026-01-01T03:00:00.000Z", "America/New_York"),
      "2025-12-31",
    );
  });
});
