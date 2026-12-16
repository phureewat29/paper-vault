import assert from "node:assert/strict";
import { describe, test } from "node:test";
import sharp from "sharp";

import { rectify } from "../src/index.ts";
import { CARD, cardSvg, ON_THE_TABLE, photoOf } from "./photos.ts";

const DARK_WOOD = [74, 52, 38] as const;
const LIGHT_LAMINATE = [200, 196, 188] as const;

const onTable = (table: readonly [number, number, number], blur?: number) =>
  photoOf({
    side: cardSvg(),
    corners: ON_THE_TABLE,
    width: 2400,
    height: 1800,
    table,
    ...(blur === undefined ? {} : { blur }),
  });

/** The mean difference, 0 to 255, between the straightened side and the card as drawn, at the side's size. */
const differenceFromCard = async (side: Uint8Array): Promise<number> => {
  const { width, height } = await sharp(side).metadata();
  const [got, drawn] = await Promise.all([
    sharp(side).removeAlpha().raw().toBuffer(),
    sharp(Buffer.from(cardSvg()))
      .resize({ width, height, fit: "fill" })
      .flatten({ background: "#ffffff" })
      .removeAlpha()
      .raw()
      .toBuffer(),
  ]);
  return (
    got.reduce(
      (sum, value, at) => sum + Math.abs(value - (drawn[at] ?? 0)),
      0,
    ) / got.length
  );
};

describe("rectify", () => {
  test("cuts a card seen at an angle out flat, at 300 dpi and its real proportions", async () => {
    const result = await rectify(await onTable(DARK_WOOD), CARD);
    assert.equal(result.condition, "rectified");
    const { width, height, format } = await sharp(result.content).metadata();
    assert.deepEqual(
      { width, height, format },
      { width: 1011, height: 638, format: "jpeg" },
    );
    assert.ok((await differenceFromCard(result.content)) < 12);
  });

  test("finds a light card on a light table by its colour", async () => {
    const result = await rectify(await onTable(LIGHT_LAMINATE), CARD);
    assert.equal(result.condition, "rectified");
    assert.ok((await differenceFromCard(result.content)) < 12);
  });

  test("refuses a card turned a quarter as sideways", async () => {
    const photo = await photoOf({
      side: cardSvg(),
      corners: [
        [700, 200],
        [1500, 260],
        [1450, 1600],
        [640, 1560],
      ],
      width: 2400,
      height: 1800,
      table: DARK_WOOD,
    });
    assert.deepEqual(await rectify(photo, CARD), { condition: "sideways" });
  });

  test("refuses a card too far from the camera for its resolution", async () => {
    const photo = await photoOf({
      side: cardSvg(),
      corners: [
        [1100, 800],
        [1330, 812],
        [1326, 960],
        [1096, 950],
      ],
      width: 2400,
      height: 1800,
      table: DARK_WOOD,
    });
    assert.deepEqual(await rectify(photo, CARD), {
      condition: "low_resolution",
      dpi: 69,
      minimumDpi: 150,
    });
  });

  test("refuses a photo out of focus", async () => {
    assert.deepEqual(await rectify(await onTable(DARK_WOOD, 9), CARD), {
      condition: "blurry",
    });
  });

  test("refuses a photo of something with other proportions", async () => {
    assert.deepEqual(
      await rectify(await onTable(DARK_WOOD), { widthMm: 125, heightMm: 88 }),
      {
        condition: "not_found",
      },
    );
  });

  test("refuses bytes that are no image", async () => {
    assert.deepEqual(
      await rectify(
        Uint8Array.from({ length: 512 }, (_, i) => i % 251),
        CARD,
      ),
      {
        condition: "unreadable",
      },
    );
  });
});
