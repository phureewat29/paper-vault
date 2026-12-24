import assert from "node:assert/strict";
import { test } from "node:test";

import type { SourceDocumentKind } from "@paper-vault/validators";
import { Hash } from "@paper-vault/validators";

import {
  checkDeposit,
  formatOf,
  hashedTogether,
  inkOf,
  isTooLarge,
  placementOf,
  sheetKept,
  sideKept,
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
  assert.equal(
    formatOf(
      bytes(0, 0, 0, 0x24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63),
    ),
    "heic",
  );
  assert.equal(formatOf(new TextEncoder().encode("GIF89a")), undefined);
  assert.equal(formatOf(bytes()), undefined);
});

const image = {
  format: "jpeg",
  inspection: { condition: "readable" },
} as const;
const sheets = {
  format: "pdf",
  inspection: { condition: "readable" },
} as const;
const fine = {
  tooLarge: false,
  kind: "other",
  files: [sheets],
} as const;

test("a deposit is refused for the first rule it breaks", () => {
  assert.deepEqual(
    checkDeposit(fine),
    ok([{ side: "scan", format: "pdf", real: undefined }]),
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

/** The Sides a deposit of images is filed as, each with the size it is rectified to. */
const filedAs = (
  kind: SourceDocumentKind,
  files: readonly (typeof image)[],
) => {
  const checked = checkDeposit({ ...fine, kind, files });
  return checked.ok
    ? checked.value.map(({ side, real }) => [
        side,
        real?.widthMm,
        real?.heightMm,
      ])
    : checked.error.kind;
};

test("the images of a kind with Sides are its Sides, in order, each to be rectified to its real size", () => {
  const two = [image, image];
  const front = ["front", 85.6, 53.98];
  const back = ["back", 85.6, 53.98];
  assert.deepEqual(filedAs("driving_license", two), [front, back]);
  assert.deepEqual(filedAs("national_id", two), [front, back]);
  assert.deepEqual(
    filedAs("national_id", [image]),
    [front],
    "a later side may be left out",
  );
  assert.deepEqual(filedAs("passport", [image]), [["data_page", 125, 88]]);
  assert.deepEqual(filedAs("house_registration", two), [
    ["first_page", 175, 115],
    ["name_page", 175, 115],
  ]);
  assert.deepEqual(filedAs("land_title_deed", two), [
    ["front", 240, 360],
    ["back", 240, 360],
  ]);
  assert.deepEqual(filedAs("bank_passbook", [image]), [
    ["first_page", 145, 92],
  ]);
});

test("one PDF, or one file of a kind without Sides, is a scan", () => {
  assert.deepEqual(
    checkDeposit({ ...fine, kind: "national_id", files: [sheets] }),
    ok([{ side: "scan", format: "pdf", real: undefined }]),
  );
  assert.deepEqual(
    checkDeposit({ ...fine, kind: "other", files: [image] }),
    ok([{ side: "scan", format: "jpeg", real: undefined }]),
  );
  assert.deepEqual(
    checkDeposit({ ...fine, kind: "company_certificate", files: [sheets] }),
    ok([{ side: "scan", format: "pdf", real: undefined }]),
  );
});

const FRONT = {
  side: "front",
  widthMm: 85.6,
  heightMm: 53.98,
  allowance: 0.05,
  paper: false,
} as const;

const PICTURE = {
  content: bytes(0x89, 0x50),
  hash: Hash.parse("c".repeat(64)),
};

test("a photo a Side cannot be cut out of is refused for the reason, naming the file and its Side", () => {
  const refused = (rectification: Parameters<typeof sideKept>[3]) =>
    sideKept(
      { side: "front", format: "png", real: FRONT },
      1,
      PICTURE,
      rectification,
    );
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
});

test("a page cut out of a picture names the picture, and a picture that is the page is kept as it came", () => {
  const scan = { side: "scan", format: "png" } as const;
  const content = bytes(0xff, 0xd8, 0xff);
  assert.deepEqual(
    sheetKept(scan, 0, PICTURE, { condition: "rectified", content }),
    ok({
      side: "scan",
      format: "jpeg",
      content,
      rectifiedFrom: PICTURE.hash,
    }),
  );
  assert.deepEqual(
    sheetKept(scan, 0, PICTURE, { condition: "as_it_came" }),
    ok({ ...scan, content: PICTURE.content, rectifiedFrom: undefined }),
  );
  assert.deepEqual(
    sheetKept({ ...scan, format: "heic" }, 0, PICTURE, {
      condition: "as_it_came",
    }),
    err({ kind: "unsupported_format", file: 0 }),
  );
});

test("a kind takes no more files than it has Sides, which the refusal lists, and a PDF only alone", () => {
  assert.deepEqual(
    checkDeposit({ ...fine, kind: "passport", files: [image, image] }),
    err({ kind: "too_many_files", sides: ["data_page"] }),
  );
  assert.deepEqual(
    checkDeposit({ ...fine, kind: "other", files: [sheets, sheets] }),
    err({ kind: "too_many_files", sides: [] }),
  );
  assert.deepEqual(
    checkDeposit({ ...fine, kind: "driving_license", files: [image, sheets] }),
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

test("a tap on the pad is a dot, and a lone moveto in an SVG, which paints nothing, is not", () => {
  const line: [number, number][] = [
    [0, 0],
    [50, 20],
  ];
  assert.deepEqual(
    inkOf({ via: "pad", paths: [line, [[80, 5]]] }),
    ok({ width: 80, height: 20, strokes: [line, [[80, 5]]] }),
  );
  assert.deepEqual(
    strokesFromSvg('<path d="M0 0 L50 20 M80 5"/>'),
    strokesFromSvg('<path d="M0 0 L50 20"/>'),
  );
  assert.deepEqual(
    strokesFromSvg('<path d="M80 5"/>'),
    err({ kind: "no_strokes" }),
  );
});

test("a number in an SVG may have an exponent", () => {
  assert.deepEqual(
    strokesFromSvg('<path d="M1e1 0 L5E-1-.5e1"/>'),
    strokesFromSvg('<path d="M10 0 L0.5 -5"/>'),
  );
  assert.ok(strokesFromSvg('<path d="M1e1 0 L5E-1-.5e1"/>').ok);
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
  assert.deepEqual(strokesFromSvg('<path d="M0 0 L 5 e 5"/>'), unreadable);
  assert.deepEqual(strokesFromSvg('<path d="e M0 0 L 5 5"/>'), unreadable);
  assert.deepEqual(strokesFromSvg('<path d="5 5 M0 0 L 5 5"/>'), unreadable);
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
