import assert from "node:assert/strict";
import { describe, test } from "node:test";
import sharp from "sharp";

import { rectifySheet, rectifySide } from "../src/index.ts";
import { evened } from "../src/light.ts";
import { decode } from "../src/raster.ts";
import {
  CARD,
  cardSvg,
  differenceFromCard,
  ON_THE_TABLE,
  photoOf,
} from "./photos.ts";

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

describe("rectifySide", () => {
  test("cuts a card seen at an angle out flat, at 300 dpi and its real proportions", async () => {
    const result = await rectifySide(await onTable(DARK_WOOD), CARD);
    assert.equal(result.condition, "rectified");
    const { width, height, format } = await sharp(result.content).metadata();
    assert.deepEqual(
      { width, height, format },
      { width: 1011, height: 638, format: "jpeg" },
    );
    assert.ok((await differenceFromCard(result.content)) < 12);
  });

  test("finds a light card on a light table by its colour", async () => {
    const result = await rectifySide(await onTable(LIGHT_LAMINATE), CARD);
    assert.equal(result.condition, "rectified");
    assert.ok((await differenceFromCard(result.content)) < 12);
  });

  test("turns a card upright, whichever way up the photo shows it", async () => {
    await Promise.all(
      [90, 180, 270].map(async (degrees) => {
        const photo = await sharp(await onTable(DARK_WOOD))
          .rotate(degrees)
          .toBuffer();
        const result = await rectifySide(photo, CARD);
        assert.equal(result.condition, "rectified");
        const difference = await differenceFromCard(result.content);
        assert.ok(difference < 14, `${degrees}°: ${difference}`);
      }),
    );
  });

  test("keeps a picture cut to the card's edges as it came, unless it is upside down", async () => {
    const card = sharp(Buffer.from(cardSvg())).flatten({
      background: "#ffffff",
    });
    assert.deepEqual(await rectifySide(await card.png().toBuffer(), CARD), {
      condition: "as_it_came",
    });
    const turned = await rectifySide(
      await card.clone().rotate(180).png().toBuffer(),
      CARD,
    );
    assert.equal(turned.condition, "rectified");
    assert.ok((await differenceFromCard(turned.content)) < 14);
  });

  test("takes no table printed on a page cut to its edges for the page", async () => {
    const rows = Array.from(
      { length: 9 },
      (_, i) =>
        `<rect x="70" y="${280 + i * 95}" width="1260" height="4" fill="#555"/>`,
    ).join("");
    const page = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="920"><rect width="1400" height="920" fill="#f2f2f2"/>${rows}<rect x="70" y="220" width="1260" height="640" fill="none" stroke="#555" stroke-width="4"/></svg>`,
    );
    assert.deepEqual(
      await rectifySide(await sharp(page).png().toBuffer(), {
        widthMm: 175,
        heightMm: 115,
        allowance: 0.12,
        paper: true,
      }),
      { condition: "as_it_came" },
    );
  });

  test("takes a picture of any size, a single pixel and a thin strip among them", async () => {
    const blank = (width: number, height: number) =>
      sharp({ create: { width, height, channels: 3, background: "#fff" } })
        .png()
        .toBuffer();
    assert.deepEqual(await rectifySide(await blank(1, 1), CARD), {
      condition: "not_found",
    });
    assert.deepEqual(await rectifySheet(await blank(1, 1)), {
      condition: "as_it_came",
    });
    assert.deepEqual(await rectifySheet(await blank(3000, 4)), {
      condition: "as_it_came",
    });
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
    const result = await rectifySide(photo, CARD);
    assert.equal(result.condition, "low_resolution");
    assert.ok(Math.abs(result.dpi - 69) <= 4, String(result.dpi));
    assert.equal(result.minimumDpi, 150);
  });

  test("refuses a photo out of focus", async () => {
    assert.deepEqual(await rectifySide(await onTable(DARK_WOOD, 9), CARD), {
      condition: "blurry",
    });
  });

  test("refuses a photo of something with other proportions", async () => {
    assert.deepEqual(
      await rectifySide(await onTable(DARK_WOOD), {
        ...CARD,
        widthMm: 125,
        heightMm: 88,
      }),
      {
        condition: "not_found",
      },
    );
  });

  test("refuses bytes that are no image", async () => {
    assert.deepEqual(
      await rectifySide(
        Uint8Array.from({ length: 512 }, (_, i) => i % 251),
        CARD,
      ),
      {
        condition: "unreadable",
      },
    );
  });
});

describe("rectifySheet", () => {
  test("cuts out a sheet of unknown size at the proportions it shows", async () => {
    const result = await rectifySheet(await onTable(DARK_WOOD));
    assert.equal(result.condition, "rectified");
    const { width, height } = await sharp(result.content).metadata();
    assert.ok(Math.abs(width / height / (85.6 / 53.98) - 1) < 0.08);
  });

  test("keeps a picture in which no sheet stands out as it came", async () => {
    const box = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1700"><rect width="1200" height="1700" fill="#fff"/><rect x="200" y="400" width="800" height="500" fill="none" stroke="#000" stroke-width="4"/></svg>',
    );
    assert.deepEqual(await rectifySheet(await sharp(box).png().toBuffer()), {
      condition: "as_it_came",
    });
  });

  test("leaves a dark picture on a page dark, and evens out a shadow on its paper", async () => {
    const page = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000"><defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#909090"/></linearGradient></defs><rect width="800" height="1000" fill="url(#g)"/><rect x="100" y="500" width="400" height="400" fill="#202020"/></svg>',
    );
    const raster = await decode(
      new Uint8Array(await sharp(page).png().toBuffer()),
      1000,
    );
    assert.ok(raster);
    const { rgb } = await evened(raster);
    const at = (x: number, y: number) => rgb[(y * 800 + x) * 3] ?? 0;
    assert.ok(Math.abs(at(40, 200) - at(760, 200)) < 20);
    assert.ok(at(300, 700) < 90);
  });
});
