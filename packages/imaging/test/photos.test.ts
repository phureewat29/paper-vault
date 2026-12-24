import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { suite, test } from "node:test";
import { sumBy, zip } from "es-toolkit";
import sharp from "sharp";

import { qrCodesIn, rectifySheet, rectifySide, trace } from "../src/index.ts";
import { CARD, differenceFromCard } from "./photos.ts";

/** Drawn Specimens, made HEIC by macOS's `sips`: nothing here can write one. */
const heic = (name: string) =>
  readFile(new URL(`${name}.heic`, import.meta.url));

test("cuts a card out of a HEIC photo taken with the phone on its side", async () => {
  const result = await rectifySide(await heic("card"), CARD);
  assert.equal(result.condition, "rectified");
  assert.equal((await sharp(result.content).metadata()).format, "jpeg");
  assert.ok((await differenceFromCard(result.content)) < 14);
});

test("keeps a HEIC picture cut to the card's edges as JPEG", async () => {
  const result = await rectifySide(await heic("card-to-its-edges"), CARD);
  assert.equal(result.condition, "rectified");
  const { format, width, height } = await sharp(result.content).metadata();
  assert.deepEqual(
    { format, width, height },
    { format: "jpeg", width: 1011, height: 638 },
  );
  assert.ok((await differenceFromCard(result.content)) < 14);
});

test("reads the QR code off a HEIC photo of a printed copy", async () => {
  const seal = Uint8Array.from(
    { length: 323 },
    (_, at) => (at * 37 + 11) % 256,
  );
  assert.deepEqual(await qrCodesIn(await heic("seal")), [seal]);
});

test("reads nothing from a HEIC photo cut short", async () => {
  const cut = (await heic("card")).subarray(0, 20_000);
  assert.deepEqual(await rectifySide(cut, CARD), { condition: "unreadable" });
  assert.deepEqual(await rectifySheet(cut), { condition: "unreadable" });
  assert.deepEqual(await trace(cut), { condition: "unreadable" });
  assert.deepEqual(await qrCodesIn(cut), []);
});

/** How alike two pictures are at 48 by 48 greys, whatever their light: 1 the same, 0 unrelated. */
const likeness = async (
  picture: Uint8Array,
  drawn: Uint8Array,
): Promise<number> => {
  const [seen, meant] = await Promise.all(
    [picture, drawn].map(async (image) => {
      const greys = await sharp(image)
        .resize(48, 48, { fit: "fill" })
        .greyscale()
        .raw()
        .toBuffer();
      const mean = sumBy([...greys], (grey) => grey) / greys.length;
      return Array.from(greys, (grey) => grey - mean);
    }),
  );
  const product = (a: readonly number[] = [], b: readonly number[] = []) =>
    sumBy(zip(a, b), ([x, y]) => x * y);
  return (
    product(seen, meant) /
    Math.sqrt(product(seen, seen) * product(meant, meant))
  );
};

// Drawn after real phone photos, with every word made up: the angles, folds, light and clutter are what people send.
suite("photos as people take them", () => {
  const drawn = (name: string) =>
    readFile(new URL(`${name}-drawn.png`, import.meta.url));

  [
    { name: "letter", shows: "a letter folded in three on a speckled desk" },
    { name: "receipt", shows: "a creased receipt lying on its side" },
    { name: "booklet", shows: "an open booklet held in a hand" },
  ].forEach(({ name, shows }) => {
    test(`cuts out ${shows}, upright and at its proportions`, async () => {
      const [result, original] = await Promise.all([
        heic(name).then(rectifySheet),
        drawn(name),
      ]);
      assert.equal(result.condition, "rectified");
      const [cut, meant] = await Promise.all([
        sharp(result.content).metadata(),
        sharp(original).metadata(),
      ]);
      const proportions =
        (cut.width / cut.height) * (meant.height / meant.width);
      assert.ok(Math.abs(proportions - 1) < 0.08, String(proportions));
      const upsideDown = await sharp(result.content).rotate(180).toBuffer();
      const [upright, turned] = await Promise.all([
        likeness(result.content, original),
        likeness(upsideDown, original),
      ]);
      assert.ok(
        upright > 0.35 && turned < 0.15,
        `${String(upright)} ${String(turned)}`,
      );
    });
  });

  test("refuses an open passbook as its first page, instead of laying both pages on their side", async () => {
    const spread = await readFile(
      new URL("passbook-open.jpg", import.meta.url),
    );
    assert.deepEqual(
      await rectifySide(spread, {
        widthMm: 145,
        heightMm: 92,
        allowance: 0.12,
        paper: true,
      }),
      { condition: "not_found" },
    );
  });
});
