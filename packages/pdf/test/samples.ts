import { crc32, deflateSync } from "node:zlib";
import { degrees, PDFDocument, rgb, StandardFonts } from "@cantoo/pdf-lib";

import type { StatementDraft } from "@paper-vault/validators";
import { Statement } from "@paper-vault/validators";

import type { CertifiedCopy, SourceFile } from "../src/index.ts";

type Pixel = readonly [number, number, number];
type TranslucentPixel = readonly [number, number, number, number];

/** As long as a Digital seal with a Thai name, purpose and recipient: 323 bytes, a QR code of version 13. */
export const DIGITAL_SEAL = Uint8Array.from({ length: 323 }, (_, at) =>
  at < 2 ? ([0x50, 0x56][at] ?? 0) : (at * 37) % 256,
);

export const statement = (
  overrides: Partial<Record<keyof StatementDraft, unknown>> = {},
): StatementDraft =>
  Statement.omit({ body: true }).parse({
    v: 1,
    issuanceId: "iss_5f2c8e1a9b7d4c3e8f6a2b1c0d9e8f7a",
    vaultKeyId:
      "3b9f6c2e8d1a4f7b0c5e9d2a6f8b1c4e7d0a3f6b9c2e5d8a1f4b7c0e3d6a9f2b",
    signerKeyId:
      "a1c4e7f0b3d6a9c2e5f8b1d4a7c0e3f6b9d2a5c8e1f4b7d0a3c6e9f2b5d8a1c4",
    principalId: "prn_0a1b2c3d4e5f60718293a4b5c6d7e8f9",
    sourceDocumentHash:
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    overlayLines: ["สำเนาถูกต้อง", "ใช้สำหรับ เปิดบัญชีธนาคาร เท่านั้น"],
    purpose: "เปิดบัญชีธนาคาร",
    issuedAt: "2026-12-16T20:15:30.123Z",
    ...overrides,
  });

export const strokes = {
  width: 300,
  height: 100,
  strokes: [
    [
      [10, 70],
      [40, 20],
      [60, 80],
      [90, 30],
      [120, 75],
      [150, 40],
      [200, 60],
      [290, 50],
    ],
    [
      [60, 90],
      [240, 85],
    ],
    [[270, 20]],
  ],
} satisfies CertifiedCopy["ink"];

/** A loop traced from a photo: an outer outline and the hole inside it. */
export const outlines = {
  width: 120,
  height: 60,
  outlines: [
    [
      [0, 30],
      [60, 0],
      [120, 30],
      [60, 60],
    ],
    [
      [30, 30],
      [60, 15],
      [90, 30],
      [60, 45],
    ],
  ],
} satisfies CertifiedCopy["ink"];

const PNG_MAGIC = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);

const u32 = (value: number): Uint8Array => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
};

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const typed = Buffer.concat([Buffer.from(type, "latin1"), data]);
  return Buffer.concat([u32(data.length), typed, u32(crc32(typed))]);
};

/** An 8-bit PNG with each pixel from `pixel`: RGB, or RGBA when it gives alpha too. */
export const png = (
  width: number,
  height: number,
  pixel: (x: number, y: number) => Pixel | TranslucentPixel,
): Uint8Array => {
  const colorType = pixel(0, 0).length === 4 ? 6 : 2;
  const rows = Array.from({ length: height }, (_, y) =>
    Uint8Array.from([
      0,
      ...Array.from({ length: width }, (_, x) => pixel(x, y)).flat(),
    ]),
  );
  const header = Buffer.concat([
    u32(width),
    u32(height),
    Uint8Array.of(8, colorType, 0, 0, 0),
  ]);
  return new Uint8Array(
    Buffer.concat([
      PNG_MAGIC,
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(Buffer.concat(rows))),
      chunk("IEND", new Uint8Array()),
    ]),
  );
};

const inside = (
  x: number,
  y: number,
  [left, top, right, bottom]: readonly [number, number, number, number],
): boolean => x >= left && x < right && y >= top && y < bottom;

/**
 * A landscape card in the shape of an ID card: a blue band along the top,
 * a red mark in the top-left corner, a photo box and lines of "text", so a
 * copy that is turned or mirrored shows at a glance.
 */
export const cardPixel =
  (width: number, height: number) =>
  (x: number, y: number): Pixel => {
    const u = x / width;
    const v = y / height;
    const areas: readonly (readonly [
      readonly [number, number, number, number],
      Pixel,
    ])[] = [
      [
        [0.02, 0.03, 0.1, 0.16],
        [210, 30, 40],
      ],
      [
        [0, 0, 1, 0.2],
        [30, 80, 160],
      ],
      [
        [0.05, 0.3, 0.3, 0.88],
        [150, 155, 165],
      ],
      ...[0.34, 0.46, 0.58, 0.7, 0.82].map(
        (top) =>
          [
            [0.36, top, top > 0.6 ? 0.75 : 0.92, top + 0.06],
            [60, 60, 70],
          ] as const,
      ),
    ];
    return areas.find(([area]) => inside(u, v, area))?.[1] ?? [232, 240, 250];
  };

export const card = (width: number): Uint8Array => {
  const height = Math.round(width * 0.63);
  return png(width, height, cardPixel(width, height));
};

const u16 = (value: number): readonly number[] => [value >> 8, value & 0xff];

/** An APP1 Exif segment that holds only an orientation tag. */
export const exifSegment = (
  orientation: number,
  order: "II" | "MM" = "MM",
): Uint8Array => {
  const tiff =
    order === "MM"
      ? [
          0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1,
        ].concat([0, orientation, 0, 0, 0, 0, 0, 0])
      : [
          0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0,
        ].concat([orientation, 0, 0, 0, 0, 0, 0, 0]);
  const exif = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  return Uint8Array.from([0xff, 0xe1, ...u16(2 + exif.length), ...exif]);
};

/** The markers of a JPEG without image data: enough for pdf-lib to embed, not for a viewer to show. */
export const jpegHeader = (
  width: number,
  height: number,
  segments: readonly Uint8Array[] = [],
): Uint8Array =>
  Uint8Array.from([
    0xff,
    0xd8,
    ...segments.flatMap((segment) => [...segment]),
    ...[0xff, 0xc0, 0, 17, 8, ...u16(height), ...u16(width), 3],
    ...[1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1],
    0xff,
    0xd9,
  ]);

/** Puts `segments` straight after the SOI marker of a real JPEG. */
export const withSegments = (
  jpeg: Uint8Array,
  segments: readonly Uint8Array[],
): Uint8Array =>
  Uint8Array.from([
    ...jpeg.subarray(0, 2),
    ...segments.flatMap((segment) => [...segment]),
    ...jpeg.subarray(2),
  ]);

/** A PDF with one page per entry, each with a frame, a title and a mark in its top-left corner. */
export const sourcePdf = async (
  pages: readonly {
    readonly size: [number, number];
    readonly rotate: number;
  }[],
): Promise<Uint8Array> => {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const font = doc.embedStandardFont(StandardFonts.Helvetica);
  pages.forEach(({ size: [width, height], rotate }, index) => {
    const page = doc.addPage([width, height]);
    page.drawRectangle({
      x: 20,
      y: 20,
      width: width - 40,
      height: height - 40,
      borderColor: rgb(0.2, 0.3, 0.6),
      borderWidth: 4,
    });
    page.drawRectangle({
      x: 30,
      y: height - 90,
      width: 60,
      height: 60,
      color: rgb(0.85, 0.1, 0.15),
    });
    page.drawText(`Page ${index + 1} - TOP`, {
      x: 110,
      y: height - 70,
      size: 28,
      font,
    });
    page.setRotation(degrees(rotate));
  });
  return doc.save();
};

/** A file that already shows whole sheets. */
export const scan = (
  format: SourceFile["format"],
  content: Uint8Array,
): SourceFile => ({
  format,
  content,
  realWidthMm: undefined,
  portrait: undefined,
});

/** An image of one Side of an original that is `realWidthMm` wide. */
export const side = (
  content: Uint8Array,
  realWidthMm: number,
  portrait?: SourceFile["portrait"],
): SourceFile => ({ format: "png", content, realWidthMm, portrait });

export const copyOf = (
  source: CertifiedCopy["source"],
  overrides: Partial<CertifiedCopy> = {},
): CertifiedCopy => ({
  statement: statement(),
  source,
  ink: strokes,
  principalName: "Phureewat A",
  timeZone: "Asia/Bangkok",
  digitalSeal: DIGITAL_SEAL,
  ...overrides,
});

/** One scan of each format, the PDF with three pages turned three ways, and the two sides of a card. */
export const sampleCopies = async () => {
  const multiPage = await sourcePdf([
    { size: [420, 595], rotate: 0 },
    { size: [842, 595], rotate: 90 },
    { size: [612, 792], rotate: 270 },
  ]);
  return {
    png: copyOf([scan("png", card(160))]),
    jpeg: copyOf([scan("jpeg", jpegHeader(64, 48, [exifSegment(6)]))], {
      ink: undefined,
    }),
    sides: copyOf([side(card(320), 85.6, "left"), side(card(320), 85.6)]),
    pdf: copyOf([scan("pdf", multiPage)], {
      statement: statement({
        overlayLines: ["Certified true copy", "สำเนาถูกต้อง น้ำ ที่ ปู่"],
        expiresAt: "2027-01-31T00:00:00.000Z",
      }),
    }),
  };
};
