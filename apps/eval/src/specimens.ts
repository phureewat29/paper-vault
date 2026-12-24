import { readFileSync } from "node:fs";
import { crc32, deflateSync, inflateSync } from "node:zlib";

import type { SourceDocumentKind } from "@paper-vault/validators";

/** A rectangle in fractions of the sheet, from its top left corner, and its grey. */
type Shape = readonly [
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  grey: number,
];

type Sheet = {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly shapes: readonly Shape[];
};

/** What a PNG shows: its grey at each pixel. */
type Picture = {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly greyAt: (x: number, y: number) => number;
};

const PAPER = 0xf4;
const TABLE = 0x40;
const RULE = 0x6e;
const TEXT = 0x9c;
const PHOTO = 0x86;
const INK = 0x22;

const chunk = (type: string, data: Buffer) => {
  const typed = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
};

/** The grey of a sheet at a point given in fractions of its width and height: the last shape over it gives it. */
const greyIn =
  ({ shapes }: Sheet) =>
  (x: number, y: number): number =>
    shapes.findLast(
      ([x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1,
    )?.[4] ?? PAPER;

const pictureOf = (drawn: Sheet): Picture => ({
  widthPx: drawn.widthPx,
  heightPx: drawn.heightPx,
  greyAt: (x, y) => greyIn(drawn)(x / drawn.widthPx, y / drawn.heightPx),
});

/** What lies in front of the camera: its size, and its grey at a point given in fractions of its width and height. */
type Flat = {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly grey: (u: number, v: number) => number;
};

const flatOf = (drawn: Sheet): Flat => ({ ...drawn, grey: greyIn(drawn) });

const PHOTO_PX = { widthPx: 1600, heightPx: 1200 } as const;

/** A phone photo taken from above of a sheet lying on a dark table, turned by `degrees`, `widthPx` wide in the photo. */
const photographed = (
  { grey, ...drawn }: Flat,
  degrees: number,
  widthPx: number,
): Picture => {
  const turn = (degrees * Math.PI) / 180;
  const heightPx = (widthPx * drawn.heightPx) / drawn.widthPx;
  return {
    ...PHOTO_PX,
    greyAt: (x, y) => {
      const [dx, dy] = [x - PHOTO_PX.widthPx / 2, y - PHOTO_PX.heightPx / 2];
      const u = (dx * Math.cos(turn) + dy * Math.sin(turn)) / widthPx + 0.5;
      const v = (dy * Math.cos(turn) - dx * Math.sin(turn)) / heightPx + 0.5;
      return u >= 0 && u < 1 && v >= 0 && v < 1 ? grey(u, v) : TABLE;
    },
  };
};

/** An 8-bit greyscale PNG. */
const pngOf = ({ widthPx, heightPx, greyAt }: Picture): Buffer => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(widthPx, 0);
  header.writeUInt32BE(heightPx, 4);
  header.writeUInt8(8, 8);
  // Each row starts with filter type 0, then one byte per pixel.
  const rows = Array.from({ length: heightPx }, (_, y) =>
    Buffer.from([
      0,
      ...Array.from({ length: widthPx }, (_, x) => greyAt(x, y)),
    ]),
  );
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};

/** A sheet of `widthMm` by `heightMm`, drawn at `pxPerMm`, inside a thin border. */
const sheet = (
  widthMm: number,
  heightMm: number,
  pxPerMm: number,
  shapes: readonly Shape[],
): Sheet => ({
  widthPx: Math.round(widthMm * pxPerMm),
  heightPx: Math.round(heightMm * pxPerMm),
  shapes: [[0, 0, 1, 1, RULE], [0.01, 0.015, 0.99, 0.985, PAPER], ...shapes],
});

/** `count` bars of text from `y`, one every `step`. */
const lines = (
  x0: number,
  x1: number,
  y: number,
  step: number,
  count: number,
): readonly Shape[] =>
  Array.from({ length: count }, (_, at): Shape => {
    const top = y + at * step;
    // Every third line is shorter, as text is.
    const end = at % 3 === 2 ? x0 + (x1 - x0) * 0.6 : x1;
    return [x0, top, end, top + step * 0.45, TEXT];
  });

/** Ruled rows of a table, with column rules at `columns`. */
const table = (
  y0: number,
  y1: number,
  rows: number,
  columns: readonly number[],
): readonly Shape[] => [
  ...Array.from({ length: rows + 1 }, (_, at): Shape => {
    const y = y0 + ((y1 - y0) * at) / rows;
    return [0.05, y, 0.95, y + 0.004, RULE];
  }),
  ...columns.map((x): Shape => [x, y0, x + 0.003, y1, RULE]),
];

const CARD_MM = [85.6, 53.98] as const;

const cardFront = (portrait: "left" | "right", band: number): Sheet =>
  sheet(...CARD_MM, 4, [
    [0.03, 0.06, 0.97, 0.2, band],
    portrait === "right"
      ? [0.7, 0.3, 0.94, 0.88, PHOTO]
      : [0.06, 0.3, 0.3, 0.88, PHOTO],
    ...(portrait === "right"
      ? lines(0.06, 0.64, 0.3, 0.12, 5)
      : lines(0.36, 0.94, 0.3, 0.12, 5)),
  ]);

const cardBack = (band: number): Sheet =>
  sheet(...CARD_MM, 4, [
    ...lines(0.06, 0.94, 0.1, 0.11, 4),
    [0.06, 0.58, 0.94, 0.64, band],
    // A barcode: stripes of two widths.
    ...Array.from({ length: 34 }, (_, at): Shape => {
      const x = 0.08 + at * 0.025;
      return [x, 0.7, x + (at % 3 === 0 ? 0.014 : 0.007), 0.9, 0x3c];
    }),
  ]);

const passportDataPage = sheet(125, 88, 3, [
  [0.03, 0.04, 0.97, 0.13, 0xc8],
  [0.05, 0.18, 0.3, 0.72, PHOTO],
  ...lines(0.35, 0.93, 0.2, 0.085, 6),
  [0.03, 0.77, 0.97, 0.96, 0xe0],
  [0.05, 0.8, 0.95, 0.85, 0x50],
  [0.05, 0.88, 0.95, 0.93, 0x50],
]);

const housePage = (titleWidth: number): Sheet =>
  sheet(175, 115, 2, [
    [0.05, 0.06, 0.95, 0.16, 0xd4],
    [0.3, 0.08, 0.3 + titleWidth, 0.13, RULE],
    ...table(0.24, 0.92, 8, [0.32, 0.62]),
    ...lines(0.07, 0.29, 0.27, 0.085, 7),
  ]);

const deedFront = sheet(240, 360, 2, [
  [0.04, 0.03, 0.96, 0.97, 0xe6],
  [0.06, 0.045, 0.94, 0.955, PAPER],
  [0.42, 0.06, 0.58, 0.13, 0x9a],
  [0.2, 0.16, 0.8, 0.2, RULE],
  ...lines(0.12, 0.88, 0.25, 0.04, 6),
  [0.12, 0.52, 0.88, 0.82, 0xdc],
  [0.32, 0.6, 0.62, 0.74, 0xa6],
  ...lines(0.12, 0.6, 0.86, 0.04, 2),
]);

const deedBack = sheet(240, 360, 2, [
  [0.05, 0.04, 0.95, 0.09, 0xd4],
  ...table(0.12, 0.94, 14, [0.22, 0.48, 0.74]),
]);

const passbookFirstPage = sheet(145, 92, 3, [
  [0.02, 0.03, 0.98, 0.2, 0xb4],
  [0.05, 0.06, 0.15, 0.17, 0x7a],
  ...lines(0.06, 0.6, 0.3, 0.1, 5),
  [0.62, 0.55, 0.94, 0.85, 0xd8],
  ...lines(0.65, 0.91, 0.6, 0.1, 2),
]);

/** A whole A4 page, as a scan of a certificate shows it. */
const a4Certificate = (title: number): Sheet =>
  sheet(210, 297, 2, [
    [0.08, 0.05, 0.92, 0.1, 0xd0],
    [0.3, 0.13, 0.7, 0.155, title],
    ...lines(0.1, 0.9, 0.2, 0.035, 16),
    [0.66, 0.78, 0.86, 0.92, 0xb0],
    [0.12, 0.88, 0.45, 0.885, RULE],
  ]);

/** A made-up image of one side of an original, drawn in grey and named as a user's file would be. */
export type Specimen = { readonly fileName: string; readonly content: Buffer };

const specimen = (fileName: string, drawn: Sheet): Specimen => ({
  fileName,
  content: pngOf(pictureOf(drawn)),
});

/** The ID card the vault holds from the start, by its front alone. */
export const ID_CARD_IN_VAULT: readonly Specimen[] = [
  specimen("id-front.png", cardFront("right", 0xb8)),
];

/** The same ID card, byte for byte, as a user hands it over a second time. */
export const ID_CARD_AGAIN: readonly Specimen[] = ID_CARD_IN_VAULT.map(
  ({ content }, side) => ({
    fileName: `card-${String(side + 1)}.png`,
    content,
  }),
);

/**
 * Phone photos a user hands over as they come: an ID card
 * turned on a table, in the HEIC an iPhone takes, which the vault straightens, and a driving
 * licence taken from too far away to copy.
 */
export const PHOTOS = {
  idCard: {
    fileName: "IMG_3307.HEIC",
    content: readFileSync(
      new URL("../specimens/id-card.heic", import.meta.url),
    ),
  },
  licenceFromAfar: {
    fileName: "IMG_3311.png",
    content: pngOf(photographed(flatOf(cardFront("left", 0xa8)), -4, 380)),
  },
} as const satisfies Readonly<Record<string, Specimen>>;

/**
 * The files a user hands over for each kind, in the kind's order of sides.
 * Some names do not follow that order, as files from a phone or a scanner
 * often do not: the agent must order them by what the user says.
 */
export const HANDED: Readonly<Record<SourceDocumentKind, readonly Specimen[]>> =
  {
    national_id: [
      specimen("id-card-front.png", cardFront("right", 0xcc)),
      specimen("id-card-back.png", cardBack(0xcc)),
    ],
    driving_license: [
      specimen("licence-front.png", cardFront("left", 0xa8)),
      specimen("licence-back.png", cardBack(0xa8)),
    ],
    passport: [specimen("passport-data-page.png", passportDataPage)],
    house_registration: [
      specimen("IMG_2041.png", housePage(0.4)),
      specimen("IMG_2042.png", housePage(0.25)),
    ],
    land_title_deed: [
      specimen("scan-2.png", deedFront),
      specimen("scan-1.png", deedBack),
    ],
    bank_passbook: [specimen("bank-book.png", passbookFirstPage)],
    company_certificate: [
      specimen("company-certificate.png", a4Certificate(0x60)),
    ],
    // As people take them: creased, and lying on its side.
    other: [
      {
        fileName: "IMG_3324.HEIC",
        content: readFileSync(
          new URL("../specimens/receipt.heic", import.meta.url),
        ),
      },
    ],
  };

const MM_PER_PT = 25.4 / 72;
// The Footer's form spans the width of an A4 page.
const A4_WIDTH_PT = 595.28;

/** The QR code an issued PDF's Footer draws: its rows of dark modules, and in millimetres its module and its distance from the page's right and bottom edges. */
type FooterQr = {
  readonly modules: readonly (readonly boolean[])[];
  readonly moduleMm: number;
  readonly rightMm: number;
  readonly bottomMm: number;
};

/** The content stream of the first form in `pdf` whose box matches, and the numbers the match holds. */
const formIn = (pdf: Uint8Array, box: RegExp) => {
  const text = Buffer.from(pdf).toString("latin1");
  const found = box.exec(text);
  const start = text.indexOf("stream\n", found?.index) + 7;
  return {
    numbers: found?.slice(1).map(Number) ?? [],
    ops: inflateSync(
      pdf.subarray(start, text.indexOf("\nendstream", start)),
    ).toString("latin1"),
  };
};

/** Reads the QR code from its form, one unit a module and one rectangle a run of dark ones, and its place from the Footer that shows it. */
const footerQrOf = (pdf: Uint8Array): FooterQr => {
  const code = formIn(pdf, /\/BBox \[ 0 0 (\d+) \1 \]/);
  const footer = formIn(pdf, /\/BBox \[ 0 0 595\.28 [\d.]+ \]/);
  const [size = 0] = code.numbers;
  const [module = 0, left = 0, bottom = 0] =
    /([\d.]+) 0 0 [\d.]+ ([\d.]+) ([\d.]+) cm/
      .exec(footer.ops)
      ?.slice(1)
      .map(Number) ?? [];
  const dark = new Set(
    [...code.ops.matchAll(/(\d+) (\d+) (\d+) 1 re/g)]
      .map((found) => found.slice(1, 4).map(Number))
      .flatMap(([x = 0, y = 0, width = 0]) =>
        Array.from(
          { length: width },
          (_, at) => `${String(size - 1 - y)},${String(x + at)}`,
        ),
      ),
  );
  return {
    modules: Array.from({ length: size }, (_, row) =>
      Array.from({ length: size }, (_, column) =>
        dark.has(`${String(row)},${String(column)}`),
      ),
    ),
    moduleMm: module * MM_PER_PT,
    rightMm: (A4_WIDTH_PT - left - size * module) * MM_PER_PT,
    bottomMm: bottom * MM_PER_PT,
  };
};

// As the Footer draws them: five lines of 4.5 pt text, 5.6 pt apart.
const LEADING_MM = 5.6 * MM_PER_PT;
const CAP_MM = 0.73 * 4.5 * MM_PER_PT;
const FOOT_MM = { width: 100, height: 40 };
const PX_PER_MM = 10;

/**
 * The foot of a printed copy, 100 mm of the sheet's right side by its
 * bottom 40 mm: the QR code where the Footer drew it, and beside it five
 * bars at the heights of the Footer's lines, the last baseline level with
 * the code's bottom.
 */
const footOfPage = ({
  modules,
  moduleMm,
  rightMm,
  bottomMm,
}: FooterQr): Flat => {
  const side = modules.length * moduleMm;
  const bottom = FOOT_MM.height - bottomMm;
  const qr = { left: FOOT_MM.width - rightMm - side, top: bottom - side };
  const size = {
    widthPx: FOOT_MM.width * PX_PER_MM,
    heightPx: FOOT_MM.height * PX_PER_MM,
  };
  const behind = greyIn({
    ...size,
    shapes: [30, 55, 35, 15, 50].map((lengthMm, line): Shape => {
      const baseline = bottom - (4 - line) * LEADING_MM;
      return [
        0.05,
        (baseline - CAP_MM) / FOOT_MM.height,
        0.05 + lengthMm / FOOT_MM.width,
        baseline / FOOT_MM.height,
        TEXT,
      ];
    }),
  });
  return {
    ...size,
    grey: (u, v) =>
      modules[Math.floor((v * FOOT_MM.height - qr.top) / moduleMm)]?.[
        Math.floor((u * FOOT_MM.width - qr.left) / moduleMm)
      ] === true
        ? INK
        : behind(u, v),
  };
};

/** A phone photo of the foot of a printed copy of `pdf`, turned on a table, as whoever holds the paper takes it to check the Digital seal. */
export const paperPhotoOf = (pdf: Uint8Array, fileName: string): Specimen => ({
  fileName,
  content: pngOf(photographed(footOfPage(footerQrOf(pdf)), 3, 1400)),
});
