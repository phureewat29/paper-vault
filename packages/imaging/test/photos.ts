import sharp from "sharp";

import type { Quad } from "../src/quad.ts";
import { homographyOf, rectangle } from "../src/quad.ts";

/** As long as a Digital seal with a Thai name, purpose and recipient: a QR code of version 20. */
export const SEAL = `eyJ${"aZ3-".repeat(160)}`;

/** ID-1, the size of a bank card, in millimetres. */
export const CARD = {
  widthMm: 85.6,
  heightMm: 53.98,
  allowance: 0.05,
  paper: false,
};

/** A drawn card at 300 dpi: rounded corners, a band, a photo box, and text to tell which way up it goes. */
export const cardSvg = (): string => {
  const lines = [
    "Specimen of a card",
    "Name Malee Sukjai",
    "Date of birth 1 January",
    "Address 12 Rama Road",
    "Number 0000 0000 00",
    "Issued at Bangkok",
  ]
    .map(
      (line, i) =>
        `<text x="60" y="${200 + i * 64}" font-size="44" font-family="sans-serif" fill="#2a2f3a">${line}</text>`,
    )
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1011" height="638"><rect width="1011" height="638" rx="38" fill="#eef0ea"/><rect y="40" width="1011" height="90" fill="#7aa3c9"/>${lines}<rect x="740" y="190" width="210" height="270" fill="#8a7c70"/></svg>`;
};

const rasterOf = async (svg: string) => {
  const { data, info } = await sharp(Buffer.from(svg))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, rgba: data };
};

/** A phone photo of a drawn side lying at `corners` on a plain table, as JPEG. */
export const photoOf = async (scene: {
  readonly side: string;
  readonly corners: Quad;
  readonly width: number;
  readonly height: number;
  readonly table: readonly [number, number, number];
  readonly blur?: number;
}): Promise<Uint8Array> => {
  const side = await rasterOf(scene.side);
  const [
    h11 = 0,
    h12 = 0,
    h13 = 0,
    h21 = 0,
    h22 = 0,
    h23 = 0,
    h31 = 0,
    h32 = 0,
  ] = homographyOf(scene.corners, rectangle(side.width, side.height));
  const rgb = Uint8Array.from(
    { length: scene.width * scene.height * 3 },
    (_, byte) => {
      const pixel = Math.floor(byte / 3);
      const channel = byte % 3;
      const x = (pixel % scene.width) + 0.5;
      const y = Math.floor(pixel / scene.width) + 0.5;
      const w = h31 * x + h32 * y + 1;
      const u = Math.floor((h11 * x + h12 * y + h13) / w);
      const v = Math.floor((h21 * x + h22 * y + h23) / w);
      const inside = u >= 0 && v >= 0 && u < side.width && v < side.height;
      const at = (v * side.width + u) * 4;
      const alpha = inside ? (side.rgba[at + 3] ?? 0) / 255 : 0;
      const table = scene.table[channel] ?? 0;
      return Math.round(
        (side.rgba[at + channel] ?? 0) * alpha + table * (1 - alpha),
      );
    },
  );
  const photo = sharp(Buffer.from(rgb), {
    raw: { width: scene.width, height: scene.height, channels: 3 },
  });
  const blurred = scene.blur === undefined ? photo : photo.blur(scene.blur);
  return new Uint8Array(await blurred.jpeg({ quality: 88 }).toBuffer());
};

/** A card seen at an angle in a 2400 × 1800 photo, about 1500 px across. */
export const ON_THE_TABLE: Quad = [
  [520, 430],
  [1990, 520],
  [2060, 1420],
  [430, 1350],
];

/** The mean difference, 0 to 255, between the straightened side and the card as drawn, at the side's size. */
export const differenceFromCard = async (side: Uint8Array): Promise<number> => {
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
