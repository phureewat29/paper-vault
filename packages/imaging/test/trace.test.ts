import assert from "node:assert/strict";
import { describe, test } from "node:test";
import sharp from "sharp";

import { preview, trace } from "../src/index.ts";
import { dilate } from "../src/pixels.ts";

const WIDTH = 1600;
const HEIGHT = 1000;

const SCRAWL =
  "M300 600 C 380 300, 460 300, 500 560 S 620 760, 700 420 C 740 300, 820 360, 800 520 C 790 640, 900 650, 980 460 L 1100 520 C 1180 560, 1260 420, 1320 480";

const ink = (colour: string) =>
  `<path d="${SCRAWL}" fill="none" stroke="${colour}" stroke-width="9" stroke-linecap="round"/><circle cx="760" cy="330" r="9" fill="${colour}"/>`;

const svg = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">${body}</svg>`;

const RULES = Array.from(
  { length: 12 },
  (_, i) =>
    `<line x1="0" x2="${WIDTH}" y1="${40 + i * 80}" y2="${40 + i * 80}" stroke="#8ea6cc" stroke-width="3"/>`,
).join("");

/** Light falls on paper and ink alike, so a shadow is black laid over both. */
const SHADOW = `<ellipse cx="1300" cy="250" rx="500" ry="260" fill="#000" opacity="0.4"/>`;

const STAMP = `<g opacity="0.75"><circle cx="700" cy="560" r="170" fill="none" stroke="#c8202a" stroke-width="10"/><text x="600" y="575" font-size="48" fill="#c8202a">STAMP</text></g>`;

const photo = async (body: string): Promise<Uint8Array> =>
  new Uint8Array(
    await sharp(Buffer.from(svg(body)))
      .jpeg({ quality: 85 })
      .toBuffer(),
  );

/** Black pixels of a drawing, cut to their box, as 0/1 at a fixed size so two drawings compare. */
const inkOfDrawing = async (
  drawing: string | Buffer,
  size: { readonly width: number; readonly height: number },
) => {
  const { data, info } = await sharp(
    Buffer.isBuffer(drawing) ? drawing : Buffer.from(drawing),
  )
    .flatten({ background: "#ffffff" })
    .greyscale()
    .threshold(128)
    .trim()
    .resize({ ...size, fit: "fill" })
    .threshold(128)
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    width: info.width,
    height: info.height,
    on: Uint8Array.from(data, (value) => (value === 0 ? 1 : 0)),
  };
};

/** How much of the true ink the trace covers and how much of the trace is ink, each within 3 px. */
const agreement = async (traced: string, truth: string) => {
  const size = { width: 800, height: 300 };
  const [got, want] = await Promise.all([
    inkOfDrawing(traced, size),
    inkOfDrawing(truth, size),
  ]);
  const near = (mask: typeof got) =>
    dilate(
      {
        width: mask.width,
        height: mask.height,
        values: Float32Array.from(mask.on),
      },
      7,
    ).values;
  const [nearGot, nearWant] = [near(got), near(want)];
  const share = (mask: Uint8Array, cover: Float32Array) =>
    mask.reduce(
      (sum, value, at) => sum + (value === 1 && cover[at] === 1 ? 1 : 0),
      0,
    ) /
    Math.max(
      1,
      mask.reduce((sum, value) => sum + value, 0),
    );
  return {
    precision: share(got.on, nearWant),
    recall: share(want.on, nearGot),
  };
};

const traced = async (body: string): Promise<string> => {
  const result = await trace(await photo(body));
  assert.equal(result.condition, "traced");
  return result.svg;
};

describe("trace", () => {
  test("keeps the blue ink and drops ruled lines and a shadow", async () => {
    const got = await traced(
      `<rect width="100%" height="100%" fill="#f2f0ea"/>${RULES}${ink("#1d2f7a")}${SHADOW}`,
    );
    const { precision, recall } = await agreement(got, svg(ink("#000")));
    assert.ok(precision > 0.97, `precision ${String(precision)}`);
    assert.ok(recall > 0.97, `recall ${String(recall)}`);
  });

  test("drops a red stamp over the ink", async () => {
    const got = await traced(
      `<rect width="100%" height="100%" fill="#f5f4f0"/>${ink("#1d2f7a")}${STAMP}`,
    );
    const { precision, recall } = await agreement(got, svg(ink("#000")));
    assert.ok(precision > 0.97, `precision ${String(precision)}`);
    assert.ok(recall > 0.93, `recall ${String(recall)}`);
  });

  test("traces a signature on a transparent background as ink on white", async () => {
    const png = await sharp(Buffer.from(svg(ink("#111"))))
      .png()
      .toBuffer();
    const result = await trace(new Uint8Array(png));
    assert.equal(result.condition, "traced");
  });

  test("finds no ink on blank paper", async () => {
    assert.deepEqual(
      await trace(
        await photo(`<rect width="100%" height="100%" fill="#efece6"/>`),
      ),
      {
        condition: "no_ink",
      },
    );
  });

  test("refuses bytes that are no image", async () => {
    assert.deepEqual(
      await trace(Uint8Array.from({ length: 512 }, (_, i) => i % 251)),
      {
        condition: "unreadable",
      },
    );
  });
});

describe("preview", () => {
  test("draws the outlines as a PNG and in half-block characters", async () => {
    const shown = await preview(
      await traced(
        `<rect width="100%" height="100%" fill="#f4f2ee"/>${ink("#202020")}`,
      ),
    );
    const { format, width } = await sharp(shown.png).metadata();
    assert.deepEqual({ format, width }, { format: "png", width: 1200 });
    assert.match(shown.text, /[▀▄█]/);
    assert.ok(shown.text.split("\n").every((line) => line.length <= 72));
  });
});
