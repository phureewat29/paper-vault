import type {
  Actor,
  HandwrittenSignatureId,
  Hash,
  Ink,
  Outlines,
  Side,
  SourceDocumentKind,
  Strokes,
} from "@paper-vault/validators";
import { MAX_SOURCE_DOCUMENT_BYTES } from "@paper-vault/validators";

import type { Result } from "../result.ts";
import type {
  CaptureRejection,
  DepositedFormat,
  DepositRejection,
  Drawing,
  Filed,
  HandwrittenSignature,
  HandwrittenSignatureCaptured,
  HandwrittenSignatureRemoved,
  Inspected,
  Kept,
  Path,
  Point,
  Portrait,
  RealSide,
  SheetRectification,
  SideRectification,
  SourceDocument,
  SourceDocumentDeposited,
} from "./model.ts";
import {
  all,
  andThen,
  err,
  firstBroken,
  fromNullable,
  gen,
  map,
  ok,
  unwrap,
} from "../result.ts";

const round = (value: number): number => Math.round(value * 100) / 100;

type Fitted = {
  readonly width: number;
  readonly height: number;
  readonly paths: [number, number][][];
};

type NoStrokes = { readonly kind: "no_strokes" };

type Pen = {
  readonly paths: readonly Path[];
  readonly cursor: Point;
  readonly start: Point;
  readonly cubic: Point | undefined;
  readonly quadratic: Point | undefined;
  readonly broken: boolean;
};

type Segment = {
  readonly letter: string;
  readonly args: readonly number[];
};

type Stroke = (pen: Pen, origin: Point, args: readonly number[]) => Pen;

/** Moves the paths so their ink starts at the origin, and measures the box they fill. */
const fitted = (paths: readonly Path[]): Result<Fitted, NoStrokes> => {
  const points = paths.flat();
  const left = points.reduce((least, [x]) => Math.min(least, x), Infinity);
  const top = points.reduce((least, [, y]) => Math.min(least, y), Infinity);
  const right = points.reduce((most, [x]) => Math.max(most, x), -Infinity);
  const bottom = points.reduce((most, [, y]) => Math.max(most, y), -Infinity);
  return points.length === 0
    ? err({ kind: "no_strokes" })
    : ok({
        width: Math.max(round(right - left), 1),
        height: Math.max(round(bottom - top), 1),
        paths: paths.map((path) =>
          path.map(([x, y]): [number, number] => [
            round(x - left),
            round(y - top),
          ]),
        ),
      });
};

const fitStrokes = (paths: readonly Path[]): Result<Strokes, NoStrokes> =>
  map(fitted(paths.filter((path) => path.length > 0)), (box) => ({
    width: box.width,
    height: box.height,
    strokes: box.paths,
  }));

/** A closed outline needs three corners; fewer is a speck of the tracing, not ink. */
const fitOutlines = (paths: readonly Path[]): Result<Outlines, NoStrokes> =>
  map(fitted(paths.filter((path) => path.length >= 3)), (box) => ({
    width: box.width,
    height: box.height,
    outlines: box.paths,
  }));

const CURVE_STEPS = 12;

const STEPS = Array.from(
  { length: CURVE_STEPS },
  (_, step) => (step + 1) / CURVE_STEPS,
);

const ARITY: Readonly<Record<string, number>> = {
  M: 2,
  L: 2,
  H: 1,
  V: 1,
  C: 6,
  S: 4,
  Q: 4,
  T: 2,
  Z: 0,
};

/** The letter of a Segment whose numbers do not fit its command. No stroke draws it. */
const MISFIT = "?";

// `e` is no command: it is the exponent of a number, such as 1e-3.
const COMMAND = /([A-DF-Za-df-z])([^A-DF-Za-df-z]*)/g;

const NUMBER = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;

const PATH_DATA = /<path\b[^>]*?\sd\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

const START: Pen = {
  paths: [],
  cursor: [0, 0],
  start: [0, 0],
  cubic: undefined,
  quadratic: undefined,
  broken: false,
};

const at = (args: readonly number[], index: number): number => args[index] ?? 0;

const from = (origin: Point, args: readonly number[], index: number): Point => [
  origin[0] + at(args, index),
  origin[1] + at(args, index + 1),
];

const reflect = (control: Point | undefined, cursor: Point): Point =>
  control === undefined
    ? cursor
    : [2 * cursor[0] - control[0], 2 * cursor[1] - control[1]];

const extend = (pen: Pen, points: readonly Point[]): Pen => {
  const current = pen.paths.at(-1);
  const end = points.at(-1);
  return current === undefined || end === undefined
    ? { ...pen, broken: true }
    : {
        ...pen,
        paths: [...pen.paths.slice(0, -1), [...current, ...points]],
        cursor: end,
        cubic: undefined,
        quadratic: undefined,
      };
};

const cubicTo = (pen: Pen, first: Point, second: Point, end: Point): Pen => {
  const [x0, y0] = pen.cursor;
  const points = STEPS.map((t): Point => {
    const u = 1 - t;
    const [a, b, c, d] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    return [
      a * x0 + b * first[0] + c * second[0] + d * end[0],
      a * y0 + b * first[1] + c * second[1] + d * end[1],
    ];
  });
  return { ...extend(pen, points), cubic: second };
};

const quadraticTo = (pen: Pen, control: Point, end: Point): Pen => {
  const [x0, y0] = pen.cursor;
  const points = STEPS.map((t): Point => {
    const u = 1 - t;
    return [
      u * u * x0 + 2 * u * t * control[0] + t * t * end[0],
      u * u * y0 + 2 * u * t * control[1] + t * t * end[1],
    ];
  });
  return { ...extend(pen, points), quadratic: control };
};

const STROKES: Readonly<Record<string, Stroke>> = {
  M: (pen, origin, args) => {
    const point = from(origin, args, 0);
    return {
      ...pen,
      paths: [...pen.paths, [point]],
      cursor: point,
      start: point,
      cubic: undefined,
      quadratic: undefined,
    };
  },
  L: (pen, origin, args) => extend(pen, [from(origin, args, 0)]),
  H: (pen, origin, args) =>
    extend(pen, [[origin[0] + at(args, 0), pen.cursor[1]]]),
  V: (pen, origin, args) =>
    extend(pen, [[pen.cursor[0], origin[1] + at(args, 0)]]),
  C: (pen, origin, args) =>
    cubicTo(
      pen,
      from(origin, args, 0),
      from(origin, args, 2),
      from(origin, args, 4),
    ),
  S: (pen, origin, args) =>
    cubicTo(
      pen,
      reflect(pen.cubic, pen.cursor),
      from(origin, args, 0),
      from(origin, args, 2),
    ),
  Q: (pen, origin, args) =>
    quadraticTo(pen, from(origin, args, 0), from(origin, args, 2)),
  T: (pen, origin, args) =>
    quadraticTo(pen, reflect(pen.quadratic, pen.cursor), from(origin, args, 0)),
  Z: (pen) => extend(pen, [pen.start]),
};

/**
 * Splits one path command into one Segment per set of arguments. Pairs
 * after a moveto are linetos. A letter that is not a command takes
 * endless numbers, so no count of them fits it, nor does anything but
 * numbers and what parts them.
 */
const segmentsOf = (letter: string, text: string): readonly Segment[] => {
  const args = (text.match(NUMBER) ?? []).map(Number);
  const arity = ARITY[letter.toUpperCase()] ?? Infinity;
  const sets = arity === 0 ? 1 : args.length / arity;
  const line = letter === "M" ? "L" : "l";
  const repeat = letter.toUpperCase() === "M" ? line : letter;
  return Number.isInteger(sets) &&
    sets > 0 &&
    /^[\s,]*$/.test(text.replaceAll(NUMBER, ""))
    ? Array.from({ length: sets }, (_, index) => ({
        letter: index === 0 ? letter : repeat,
        args: args.slice(index * arity, (index + 1) * arity),
      }))
    : [{ letter: MISFIT, args }];
};

const draw = (pen: Pen, segment: Segment): Pen => {
  const stroke = STROKES[segment.letter.toUpperCase()];
  const relative = segment.letter !== segment.letter.toUpperCase();
  return stroke === undefined
    ? { ...pen, broken: true }
    : stroke(pen, relative ? pen.cursor : [0, 0], segment.args);
};

const pathsOf = (data: string): Pen =>
  [...data.matchAll(COMMAND)]
    .flatMap(([, letter = "", text = ""]) => segmentsOf(letter, text))
    .reduce(draw, {
      ...START,
      broken: data.replaceAll(COMMAND, "").trim() !== "",
    });

/**
 * Reads the `<path>` data of an SVG. Arcs and `transform` attributes are
 * refused: drawing them wrongly would put a signature on a copy that is
 * not the vault's.
 */
const svgPaths = (
  svg: string,
): Result<readonly Path[], { readonly kind: "unreadable_svg" }> => {
  const pens = [...svg.matchAll(PATH_DATA)].map(([, double, single]) =>
    pathsOf(double ?? single ?? ""),
  );
  const unreadable =
    pens.length === 0 ||
    pens.some((pen) => pen.broken) ||
    /\stransform\s*=/.test(svg);
  return unreadable
    ? err({ kind: "unreadable_svg" })
    : ok(pens.flatMap((pen) => pen.paths));
};

/** Pen paths are Strokes; a photo's traced outlines are Outlines, each subpath one closed shape. */
export const inkOf = (drawing: Drawing): Result<Ink, CaptureRejection> => {
  switch (drawing.via) {
    case "pad":
      return fitStrokes(drawing.paths);
    case "svg":
      // SVG paints nothing for a lone moveto, and the Operator's preview is that SVG painted: the copy may show no dot it did not.
      return andThen(svgPaths(drawing.svg), (paths) =>
        fitStrokes(paths.filter((path) => path.length > 1)),
      );
    case "photo":
      return andThen(svgPaths(drawing.svg), fitOutlines);
  }
};

export const handwrittenSignatureCaptured = (
  signature: HandwrittenSignature,
  via: Drawing["via"],
  actor: Actor,
): HandwrittenSignatureCaptured => ({
  type: "HandwrittenSignatureCaptured",
  actor,
  details: {
    handwrittenSignatureId: signature.id,
    label: signature.label,
    hash: signature.hash,
    via,
  },
});

export const handwrittenSignatureRemoved = (
  handwrittenSignatureId: HandwrittenSignatureId,
  actor: Actor,
): HandwrittenSignatureRemoved => ({
  type: "HandwrittenSignatureRemoved",
  actor,
  details: { handwrittenSignatureId },
});

/** For a size a standard fixes. */
const EXACT = 0.05;

/** For a size nobody publishes, taken from what is sold to hold the original. */
const ABOUT = 0.12;

/** ISO/IEC 7810 ID-1, the size of a bank card. */
const CARD = {
  widthMm: 85.6,
  heightMm: 53.98,
  allowance: EXACT,
  paper: false,
};

/**
 * The Sides of each kind, in the order they are deposited and copied.
 * A kind with none is deposited as a scan.
 */
const SIDES: Record<SourceDocumentKind, readonly RealSide[]> = {
  national_id: [
    { side: "front", ...CARD, portrait: "right" },
    { side: "back", ...CARD },
  ],
  driving_license: [
    { side: "front", ...CARD, portrait: "left" },
    { side: "back", ...CARD },
  ],
  passport: [
    {
      side: "data_page",
      widthMm: 125,
      heightMm: 88,
      allowance: EXACT,
      paper: false,
      portrait: "left",
    },
  ],
  house_registration: [
    {
      side: "first_page",
      widthMm: 175,
      heightMm: 115,
      allowance: ABOUT,
      paper: true,
    },
    {
      side: "name_page",
      widthMm: 175,
      heightMm: 115,
      allowance: ABOUT,
      paper: true,
    },
  ],
  land_title_deed: [
    {
      side: "front",
      widthMm: 240,
      heightMm: 360,
      allowance: ABOUT,
      paper: true,
    },
    {
      side: "back",
      widthMm: 240,
      heightMm: 360,
      allowance: ABOUT,
      paper: true,
    },
  ],
  bank_passbook: [
    {
      side: "first_page",
      widthMm: 145,
      heightMm: 92,
      allowance: ABOUT,
      paper: true,
    },
  ],
  company_certificate: [],
  other: [],
};

/** How a file is laid on paper: an image of a Side at its real width, a scan as it is. */
export const placementOf = (
  kind: SourceDocumentKind,
  side: Side,
): {
  readonly realWidthMm: number | undefined;
  readonly portrait: Portrait | undefined;
} => {
  const real = SIDES[kind].find((known) => known.side === side);
  return { realWidthMm: real?.widthMm, portrait: real?.portrait };
};

/** What each format starts with, from the byte given. A HEIC photo's first four bytes are a length. */
const MAGIC: readonly (readonly [
  DepositedFormat,
  number,
  readonly number[],
])[] = [
  ["png", 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ["jpeg", 0, [0xff, 0xd8, 0xff]],
  ["pdf", 0, [0x25, 0x50, 0x44, 0x46, 0x2d]],
  ["heic", 4, [0x66, 0x74, 0x79, 0x70]],
];

export const formatOf = (content: Uint8Array): DepositedFormat | undefined =>
  MAGIC.find(([, from, magic]) =>
    magic.every((byte, at) => content[from + at] === byte),
  )?.[0];

export const isTooLarge = (contents: readonly Uint8Array[]): boolean =>
  contents.reduce((sum, content) => sum + content.byteLength, 0) >
  MAX_SOURCE_DOCUMENT_BYTES;

/** What a SourceDocument's content hash is taken over: its files' hashes, one after another. */
export const hashedTogether = (hashes: readonly Hash[]): Uint8Array =>
  new TextEncoder().encode(hashes.join(""));

const readable = (
  { format, inspection }: Inspected,
  file: number,
): Result<DepositedFormat, DepositRejection> =>
  format !== undefined && inspection.condition === "readable"
    ? ok(format)
    : err({
        kind:
          inspection.condition === "encrypted"
            ? "encrypted_pdf"
            : "unsupported_format",
        file,
      });

const asSide = (
  format: DepositedFormat,
  file: number,
  sides: readonly RealSide[],
): Result<Filed, DepositRejection> =>
  andThen(
    fromNullable(sides[file], {
      kind: "too_many_files",
      sides: sides.map((real) => real.side),
    }),
    (real) =>
      format === "pdf"
        ? err({ kind: "unsupported_format", file })
        : ok({ side: real.side, format, real }),
  );

/** One PDF, or one file of a kind without Sides, is a scan. Otherwise each file shows the kind's next Side. */
const filed = (
  kind: SourceDocumentKind,
  formats: readonly DepositedFormat[],
): Result<readonly Filed[], DepositRejection> => {
  const sides = SIDES[kind];
  const [first, ...rest] = formats;
  const isScan =
    first !== undefined &&
    rest.length === 0 &&
    (first === "pdf" || sides.length === 0);
  return isScan
    ? ok([{ side: "scan", format: first, real: undefined }])
    : all(formats.map((format, index) => asSide(format, index, sides)));
};

/** A picture as it is kept: the page cut out of it, which names the picture it came from, or the picture as it came. */
export const sheetKept = (
  { side, format }: Omit<Filed, "real">,
  file: number,
  picture: { readonly content: Uint8Array; readonly hash: Hash },
  rectification: SheetRectification,
): Result<Kept, DepositRejection> => {
  switch (rectification.condition) {
    case "rectified":
      return ok({
        side,
        format: "jpeg",
        content: rectification.content,
        rectifiedFrom: picture.hash,
      });
    case "as_it_came":
      // Nothing can lay a HEIC on paper, so Rectification always makes a JPEG of one.
      return format === "heic"
        ? err({ kind: "unsupported_format", file })
        : ok({
            side,
            format,
            content: picture.content,
            rectifiedFrom: undefined,
          });
    case "unreadable":
      return err({ kind: "unsupported_format", file });
  }
};

/** The same of a picture of a Side, or why the Side could not be cut out of it. */
export const sideKept = (
  filed: Filed & { readonly real: RealSide },
  file: number,
  picture: { readonly content: Uint8Array; readonly hash: Hash },
  rectification: SideRectification,
): Result<Kept, DepositRejection> => {
  const { side, widthMm, heightMm } = filed.real;
  switch (rectification.condition) {
    case "not_found":
      return err({ kind: "side_not_found", file, side, widthMm, heightMm });
    case "low_resolution":
      return err({
        kind: "low_resolution",
        file,
        side,
        dpi: rectification.dpi,
        minimumDpi: rectification.minimumDpi,
      });
    case "blurry":
      return err({ kind: "blurry", file, side });
    case "rectified":
    case "as_it_came":
    case "unreadable":
      return sheetKept(filed, file, picture, rectification);
  }
};

export const checkDeposit = (facts: {
  readonly tooLarge: boolean;
  readonly kind: SourceDocumentKind;
  readonly files: readonly Inspected[];
}): Result<readonly Filed[], DepositRejection> =>
  gen(function* () {
    yield* unwrap(
      firstBroken<DepositRejection>([[facts.tooLarge, { kind: "too_large" }]]),
    );
    const formats = yield* unwrap(
      all(facts.files.map((file, index) => readable(file, index))),
    );
    return yield* unwrap(filed(facts.kind, formats));
  });

export const sourceDocumentDeposited = (
  document: SourceDocument,
  actor: Actor,
): SourceDocumentDeposited => ({
  type: "SourceDocumentDeposited",
  actor,
  details: {
    sourceDocumentId: document.id,
    kind: document.kind,
    label: document.label,
    contentHash: document.contentHash,
    files: document.files.map(
      ({ side, format, contentHash, rectifiedFrom }) => ({
        side,
        format,
        contentHash,
        ...(rectifiedFrom === undefined ? {} : { rectifiedFrom }),
      }),
    ),
  },
});
