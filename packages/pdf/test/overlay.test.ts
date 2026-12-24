import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { create } from "fontkit";

import { shape } from "../src/glyphs.ts";
import { overlayOf } from "../src/overlay.ts";
import { outlines, strokes } from "./samples.ts";

const loaded = create(
  readFileSync(new URL("../assets/Sarabun-Regular.ttf", import.meta.url)),
);
const font = "layout" in loaded ? loaded : assert.fail("not a single font");

const close = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);

describe("shape", () => {
  test("places Thai marks without advancing the pen", () => {
    close(shape(font, "ปู่").advance, shape(font, "ป").advance);
    close(shape(font, "ที่").advance, shape(font, "ท").advance);
  });

  test("splits SARA AM into NIKHAHIT and SARA AA, as Thai shaping must", () => {
    close(shape(font, "น้ำ").advance, shape(font, "นา").advance);
  });

  test("draws every glyph that has an outline", () => {
    const shaped = shape(font, "สำเนาถูกต้อง Abc");
    assert.ok(shaped.glyphs.length >= 13);
    assert.equal(
      shaped.glyphs.filter(({ outline }) => outline.length === 0).length,
      1,
    );
  });
});

describe("overlayOf", () => {
  const caption = ["(Phureewat A)", "2026-12-17"];

  test("shrinks a long line instead of letting it run off", () => {
    const short = overlayOf(font, {
      overlayLines: ["สำเนาถูกต้อง"],
      ink: undefined,
      caption,
    });
    const long = overlayOf(font, {
      overlayLines: ["ใช้สำหรับ เปิดบัญชีธนาคาร เท่านั้น ".repeat(4)],
      ink: undefined,
      caption,
    });
    assert.ok(long.width <= 440 + 1e-9, `${long.width}`);
    assert.ok(long.height < short.height, "the long line is set smaller");
  });

  test("makes room for the HandwrittenSignature only when there is one", () => {
    const content = { overlayLines: ["สำเนาถูกต้อง"], caption };
    const signed = overlayOf(font, { ...content, ink: strokes });
    const unsigned = overlayOf(font, { ...content, ink: undefined });
    assert.ok(signed.height > unsigned.height);
    assert.ok(signed.ops.some((op) => op.toString() === "S"));
    assert.ok(!unsigned.ops.some((op) => op.toString() === "S"));
  });

  test("draws a dot, a stroke of one point, as a line to itself", () => {
    const ops = overlayOf(font, {
      overlayLines: ["x"],
      ink: { width: 1, height: 1, strokes: [[[0, 0]]] },
      caption,
    }).ops.map(String);
    const [move, line] = ops.slice(ops.indexOf("S") - 2);
    assert.equal(line, move?.replace(/m$/u, "l"));
  });

  test("fills a traced HandwrittenSignature even-odd, so that the hole in a loop stays paper", () => {
    const content = { overlayLines: ["สำเนาถูกต้อง"], caption };
    const closes = (ops: readonly string[]) =>
      ops.filter((op) => op === "h").length;
    const ops = overlayOf(font, { ...content, ink: outlines }).ops.map(String);
    const unsigned = overlayOf(font, { ...content, ink: undefined }).ops.map(
      String,
    );
    assert.equal(closes(ops) - closes(unsigned), 2, "one per outline");
    assert.ok(ops.includes("f*"));
    assert.ok(!ops.includes("S"), "an outline is filled, not drawn with a pen");
  });

  test("writes in ink", () => {
    const overlay = overlayOf(font, {
      overlayLines: ["x"],
      ink: undefined,
      caption,
    });
    assert.equal(overlay.ops[0]?.toString(), "0.09 0.18 0.55 rg");
    assert.equal(overlay.ops[1]?.toString(), "0.09 0.18 0.55 RG");
  });
});
