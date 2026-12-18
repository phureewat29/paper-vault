import assert from "node:assert/strict";
import { test } from "node:test";

import { Hash } from "@paper-vault/validators";

import {
  checkDeposit,
  formatOf,
  hashedTogether,
  inkOf,
  isCopied,
  isTooLarge,
  keptFrom,
  placementOf,
} from "../src/custody/services.ts";
import { err, ok } from "../src/result.ts";

const bytes = (...values: number[]) => new Uint8Array(values);

const strokesFromSvg = (svg: string) => inkOf({ via: "svg", svg });

test("the format is read from the content", () => {
  assert.equal(
    formatOf(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0)),
    "png",
  );
  assert.equal(formatOf(bytes(0xff, 0xd8, 0xff, 0xe0)), "jpeg");
  assert.equal(formatOf(new TextEncoder().encode("%PDF-1.7")), "pdf");
  assert.equal(formatOf(new TextEncoder().encode("GIF89a")), undefined);
  assert.equal(formatOf(bytes()), undefined);
});

const image = (width: number, height: number) =>
  ({
    format: "jpeg",
    inspection: { condition: "readable", width, height },
  }) as const;
const card = image(856, 540);
const sheets = {
  format: "pdf",
  inspection: { condition: "readable", width: 595, height: 842 },
} as const;
const fine = {
  allowed: true,
  principalExists: true,
  tooLarge: false,
  kind: "other",
  files: [sheets],
} as const;

test("a deposit is refused for the first rule it breaks", () => {
  assert.deepEqual(
    checkDeposit(fine),
    ok([{ side: "scan", format: "pdf", rectifyTo: undefined }]),
  );
  assert.deepEqual(
    checkDeposit({ ...fine, allowed: false, principalExists: false }),
    err({ kind: "forbidden" }),
  );
  assert.deepEqual(
    checkDeposit({ ...fine, principalExists: false }),
    err({ kind: "principal_not_found" }),
  );
  assert.deepEqual(
    checkDeposit({ ...fine, tooLarge: true }),
    err({ kind: "too_large" }),
  );
  assert.deepEqual(
    checkDeposit({
      ...fine,
      files: [{ format: "pdf", inspection: { condition: "encrypted" } }],
    }),
    err({ kind: "encrypted_pdf", file: 0 }),
  );
  assert.deepEqual(
    checkDeposit({
      ...fine,
      files: [{ format: undefined, inspection: { condition: "unreadable" } }],
    }),
    err({ kind: "unsupported_format", file: 0 }),
  );
  assert.deepEqual(
    checkDeposit({
      ...fine,
      files: [{ format: "png", inspection: { condition: "unreadable" } }],
    }),
    err({ kind: "unsupported_format", file: 0 }),
  );
});

test("the images of a kind with Sides are its Sides, in order", () => {
  assert.deepEqual(
    checkDeposit({ ...fine, kind: "driving_license", files: [card, card] }),
    ok([
      { side: "front", format: "jpeg", rectifyTo: undefined },
      { side: "back", format: "jpeg", rectifyTo: undefined },
    ]),
  );
  assert.deepEqual(
    checkDeposit({ ...fine, kind: "driving_license", files: [card] }),
    ok([{ side: "front", format: "jpeg", rectifyTo: undefined }]),
  );
  assert.deepEqual(
    checkDeposit({ ...fine, kind: "passport", files: [image(1250, 880)] }),
    ok([{ side: "data_page", format: "jpeg", rectifyTo: undefined }]),
  );
  assert.deepEqual(
    checkDeposit({
      ...fine,
      kind: "house_registration",
      files: [image(1700, 1200), image(1850, 1250)],
    }),
    ok([
      { side: "first_page", format: "jpeg", rectifyTo: undefined },
      { side: "name_page", format: "jpeg", rectifyTo: undefined },
    ]),
  );
  assert.deepEqual(
    checkDeposit({
      ...fine,
      kind: "land_title_deed",
      files: [image(2400, 3600), image(2400, 3600)],
    }),
    ok([
      { side: "front", format: "jpeg", rectifyTo: undefined },
      { side: "back", format: "jpeg", rectifyTo: undefined },
    ]),
  );
  assert.deepEqual(
    checkDeposit({
      ...fine,
      kind: "bank_passbook",
      files: [image(1500, 1000)],
    }),
    ok([{ side: "first_page", format: "jpeg", rectifyTo: undefined }]),
  );
});

test("one PDF, or one file of a kind without Sides, is a scan", () => {
  assert.deepEqual(
    checkDeposit({ ...fine, kind: "national_id", files: [sheets] }),
    ok([{ side: "scan", format: "pdf", rectifyTo: undefined }]),
  );
  assert.deepEqual(
    checkDeposit({ ...fine, kind: "other", files: [image(3000, 4000)] }),
    ok([{ side: "scan", format: "jpeg", rectifyTo: undefined }]),
  );
  assert.deepEqual(
    checkDeposit({ ...fine, kind: "company_certificate", files: [sheets] }),
    ok([{ side: "scan", format: "pdf", rectifyTo: undefined }]),
  );
});

const CARD_SIDE = { widthMm: 85.6, heightMm: 53.98, allowance: 0.05 };

test("an image that is not cropped to its Side is a photo, to be rectified to the Side's real size", () => {
  const id = { ...fine, kind: "national_id" } as const;
  const front = { side: "front", ...CARD_SIDE, portrait: "right" } as const;
  assert.deepEqual(
    checkDeposit({ ...id, files: [image(4000, 3000)] }),
    ok([{ side: "front", format: "jpeg", rectifyTo: front }]),
  );
  assert.deepEqual(
    checkDeposit({ ...id, files: [image(540, 856)] }),
    ok([{ side: "front", format: "jpeg", rectifyTo: front }]),
  );
  assert.deepEqual(
    checkDeposit({ ...id, files: [image(856, 560)] }),
    ok([{ side: "front", format: "jpeg", rectifyTo: undefined }]),
  );
  assert.deepEqual(
    checkDeposit({
      ...fine,
      kind: "house_registration",
      files: [image(4000, 3000)],
    }),
    ok([
      {
        side: "first_page",
        format: "jpeg",
        rectifyTo: {
          side: "first_page",
          widthMm: 175,
          heightMm: 115,
          allowance: 0.12,
        },
      },
    ]),
  );
});

test("a photo that cannot be rectified is refused for the reason, naming the file and its Side", () => {
  const front = { side: "front", ...CARD_SIDE } as const;
  const photoHash = Hash.parse("c".repeat(64));
  const refused = (rectification: Parameters<typeof keptFrom>[2]) =>
    keptFrom(front, 1, rectification, photoHash);
  assert.deepEqual(
    refused({ condition: "not_found" }),
    err({
      kind: "side_not_found",
      file: 1,
      side: "front",
      widthMm: 85.6,
      heightMm: 53.98,
    }),
  );
  assert.deepEqual(
    refused({ condition: "sideways" }),
    err({ kind: "sideways", file: 1, side: "front" }),
  );
  assert.deepEqual(
    refused({ condition: "low_resolution", dpi: 96, minimumDpi: 150 }),
    err({
      kind: "low_resolution",
      file: 1,
      side: "front",
      dpi: 96,
      minimumDpi: 150,
    }),
  );
  assert.deepEqual(
    refused({ condition: "blurry" }),
    err({ kind: "blurry", file: 1, side: "front" }),
  );
  assert.deepEqual(
    refused({ condition: "unreadable" }),
    err({ kind: "unsupported_format", file: 1 }),
  );
  const content = bytes(0xff, 0xd8, 0xff);
  assert.deepEqual(
    refused({ condition: "rectified", content, dpi: 300 }),
    ok({ side: "front", format: "jpeg", content, rectifiedFrom: photoHash }),
  );
});

test("a kind takes no more files than it has Sides, which the refusal lists, and a PDF only alone", () => {
  assert.deepEqual(
    checkDeposit({ ...fine, kind: "passport", files: [card, card] }),
    err({ kind: "too_many_files", sides: ["data_page"] }),
  );
  assert.deepEqual(
    checkDeposit({ ...fine, kind: "national_id", files: [card, card] }),
    err({ kind: "too_many_files", sides: ["front"] }),
    "an ID card is copied by its front only",
  );
  assert.deepEqual(
    checkDeposit({ ...fine, kind: "other", files: [sheets, sheets] }),
    err({ kind: "too_many_files", sides: [] }),
  );
  assert.deepEqual(
    checkDeposit({ ...fine, kind: "driving_license", files: [card, sheets] }),
    err({ kind: "unsupported_format", file: 1 }),
  );
});

test("a Side is laid on paper at its real width, clear of the face", () => {
  assert.deepEqual(placementOf("national_id", "front"), {
    realWidthMm: 85.6,
    portrait: "right",
  });
  assert.deepEqual(placementOf("driving_license", "front"), {
    realWidthMm: 85.6,
    portrait: "left",
  });
  assert.deepEqual(placementOf("passport", "data_page"), {
    realWidthMm: 125,
    portrait: "left",
  });
  assert.deepEqual(placementOf("driving_license", "back"), {
    realWidthMm: 85.6,
    portrait: undefined,
  });
  assert.deepEqual(placementOf("national_id", "scan"), {
    realWidthMm: undefined,
    portrait: undefined,
  });
});

test("a kind's copies show only the Sides it has now, and scans", () => {
  assert.equal(isCopied("national_id", "front"), true);
  assert.equal(isCopied("national_id", "back"), false);
  assert.equal(isCopied("driving_license", "back"), true);
  assert.equal(isCopied("national_id", "scan"), true);
});

test("the size limit is on a document's files together", () => {
  const megabytes = (count: number) => new Uint8Array(count * 1024 * 1024);
  assert.equal(isTooLarge([megabytes(25)]), false);
  assert.equal(isTooLarge([megabytes(13), megabytes(12)]), false);
  assert.equal(isTooLarge([megabytes(13), megabytes(13)]), true);
});

test("the content hash is taken over the files' hashes in order", () => {
  const [first, second] = [
    Hash.parse("a".repeat(64)),
    Hash.parse("b".repeat(64)),
  ];
  assert.deepEqual(
    hashedTogether([first, second]),
    new TextEncoder().encode("a".repeat(64) + "b".repeat(64)),
  );
  assert.notDeepEqual(
    hashedTogether([first, second]),
    hashedTogether([second, first]),
  );
});

test("strokes are moved to the origin and measured", () => {
  assert.deepEqual(
    inkOf({
      via: "pad",
      paths: [
        [
          [10, 20],
          [30, 60],
        ],
        [],
        [[20, 25]],
      ],
    }),
    ok({
      width: 20,
      height: 40,
      strokes: [
        [
          [0, 0],
          [20, 40],
        ],
        [[10, 5]],
      ],
    }),
  );
  assert.deepEqual(
    inkOf({ via: "pad", paths: [[], []] }),
    err({ kind: "no_strokes" }),
  );
});

test("an SVG path becomes strokes, absolute and relative alike", () => {
  const absolute = strokesFromSvg(
    '<svg><path d="M10 10 L 30 10 V 30 H 10 Z"/></svg>',
  );
  const relative = strokesFromSvg(
    "<svg><path d='m10,10 l20,0 v20 h-20 z'/></svg>",
  );
  const square = ok({
    width: 20,
    height: 20,
    strokes: [
      [
        [0, 0],
        [20, 0],
        [20, 20],
        [0, 20],
        [0, 0],
      ],
    ],
  });
  assert.deepEqual(absolute, square);
  assert.deepEqual(relative, square);
});

test("curves are flattened to end where they end", () => {
  const curved = strokesFromSvg(
    '<path d="M0 0 C 0 10, 10 10, 10 0 S 20 -10, 20 0 Q 25 5 30 0 T 40 0"/>',
  );
  assert.ok(curved.ok && "strokes" in curved.value);
  const [stroke] = curved.value.strokes;
  assert.equal(stroke?.length, 1 + 4 * 12);
  assert.deepEqual(stroke.at(-1)?.[0], 40);
  assert.equal(curved.value.width, 40);
});

test("an SVG that cannot be drawn faithfully is refused", () => {
  const unreadable = err({ kind: "unreadable_svg" });
  assert.deepEqual(
    strokesFromSvg("<svg><rect width='10' height='10'/></svg>"),
    unreadable,
  );
  assert.deepEqual(
    strokesFromSvg('<path d="M0 0 A 5 5 0 0 1 10 10"/>'),
    unreadable,
  );
  assert.deepEqual(strokesFromSvg('<path d="L 5 5"/>'), unreadable);
  assert.deepEqual(strokesFromSvg('<path d="M0 0 L 5"/>'), unreadable);
  assert.deepEqual(
    strokesFromSvg('<g transform="scale(2)"><path d="M0 0 L 5 5"/></g>'),
    unreadable,
  );
});

test("a photo's traced outlines become closed Outlines, each subpath one shape", () => {
  assert.deepEqual(
    inkOf({
      via: "photo",
      svg: '<svg><path d="M10 10 L 30 10 L 30 30 L 10 30 Z M15 15 L 25 15 L 25 25 L 15 25 Z M40 40 L 41 41" fill="#000000"/></svg>',
    }),
    ok({
      width: 20,
      height: 20,
      outlines: [
        [
          [0, 0],
          [20, 0],
          [20, 20],
          [0, 20],
          [0, 0],
        ],
        [
          [5, 5],
          [15, 5],
          [15, 15],
          [5, 15],
          [5, 5],
        ],
      ],
    }),
  );
  assert.deepEqual(
    inkOf({ via: "photo", svg: '<path d="M0 0 L 5 5"/>' }),
    err({ kind: "no_strokes" }),
  );
});
