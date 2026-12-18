import type {
  Actor,
  Format,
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
  DepositRejection,
  Drawing,
  Filed,
  HandwrittenSignature,
  HandwrittenSignatureCaptured,
  Inspected,
  Kept,
  Path,
  Point,
  Portrait,
  Principal,
  PrincipalCreated,
  Readable,
  RealSide,
  Rectification,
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

const COMMAND = /([A-Za-z])([^A-Za-z]*)/g;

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
 * endless numbers, so no count of them fits it.
 */
const segmentsOf = (letter: string, text: string): readonly Segment[] => {
  const args = (text.match(NUMBER) ?? []).map(Number);
  const arity = ARITY[letter.toUpperCase()] ?? Infinity;
  const sets = arity === 0 ? 1 : args.length / arity;
  const line = letter === "M" ? "L" : "l";
  const repeat = letter.toUpperCase() === "M" ? line : letter;
  return Number.isInteger(sets) && sets > 0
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
    .reduce(draw, START);

/**
 * Reads the `<path>` data of an SVG. Arcs and `transform` attributes are
 * refused: drawing them wrongly would put a signature on a copy that is
 * not the Principal's.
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
export const inkOf = (
  drawing: Drawing,
): Result<Ink, Exclude<CaptureRejection, { kind: "principal_not_found" }>> => {
  switch (drawing.via) {
    case "pad":
      return fitStrokes(drawing.paths);
    case "svg":
      return andThen(svgPaths(drawing.svg), fitStrokes);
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
    principalId: signature.principalId,
    label: signature.label,
    hash: signature.hash,
    via,
  },
});

export const principalCreated = (
  principal: Principal,
  actor: Actor,
): PrincipalCreated => ({
  type: "PrincipalCreated",
  actor,
  details: { principalId: principal.id, kind: principal.kind },
});

/** For a size a standard fixes. */
const EXACT = 0.05;

/** For a size nobody publishes, taken from what is sold to hold the original. */
const ABOUT = 0.12;

/** ISO/IEC 7810 ID-1, the size of a bank card. */
const CARD = { widthMm: 85.6, heightMm: 53.98, allowance: EXACT };

/**
 * The Sides of each kind, in the order they are deposited and copied.
 * A kind with none is deposited as a scan.
 */
const SIDES: Record<SourceDocumentKind, readonly RealSide[]> = {
  // The back holds the laser code, which with the front lets anyone check the card online as its holder.
  national_id: [{ side: "front", ...CARD, portrait: "right" }],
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
      portrait: "left",
    },
  ],
  house_registration: [
    { side: "first_page", widthMm: 175, heightMm: 115, allowance: ABOUT },
    { side: "name_page", widthMm: 175, heightMm: 115, allowance: ABOUT },
  ],
  land_title_deed: [
    { side: "front", widthMm: 240, heightMm: 360, allowance: ABOUT },
    { side: "back", widthMm: 240, heightMm: 360, allowance: ABOUT },
  ],
  bank_passbook: [
    { side: "first_page", widthMm: 145, heightMm: 92, allowance: ABOUT },
  ],
  company_certificate: [],
  other: [],
};

/** Whether a kind's copies show a Side: a kind loses a Side it no longer copies, though files kept for it stay. */
export const isCopied = (kind: SourceDocumentKind, side: Side): boolean =>
  side === "scan" || SIDES[kind].some((known) => known.side === side);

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

const MAGIC: readonly (readonly [Format, readonly number[]])[] = [
  ["png", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ["jpeg", [0xff, 0xd8, 0xff]],
  ["pdf", [0x25, 0x50, 0x44, 0x46, 0x2d]],
];

export const formatOf = (content: Uint8Array): Format | undefined =>
  MAGIC.find(([, magic]) =>
    magic.every((byte, at) => content[at] === byte),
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
): Result<Readable, DepositRejection> =>
  format !== undefined && inspection.condition === "readable"
    ? ok({ format, proportions: inspection.width / inspection.height })
    : err({
        kind:
          inspection.condition === "encrypted"
            ? "encrypted_pdf"
            : "unsupported_format",
        file,
      });

/** How far an image's proportions are from its Side's, as a share of the Side's. */
const offBy = (file: Readable, real: RealSide): number =>
  Math.abs(file.proportions / (real.widthMm / real.heightMm) - 1);

/**
 * An image with its Side's proportions is taken to be cropped to its
 * edges, and kept as it came. Any other image is a photo of the Side, to
 * be rectified.
 */
const asSide = (
  file: Readable,
  index: number,
  next: RealSide | undefined,
  sides: readonly RealSide[],
): Result<Filed, DepositRejection> =>
  andThen(
    fromNullable(next, {
      kind: "too_many_files",
      sides: sides.map((real) => real.side),
    }),
    (real) =>
      map(
        firstBroken<DepositRejection>([
          [file.format === "pdf", { kind: "unsupported_format", file: index }],
        ]),
        () => ({
          side: real.side,
          format: file.format,
          rectifyTo: offBy(file, real) > real.allowance ? real : undefined,
        }),
      ),
  );

/** One PDF, or one file of a kind without Sides, is a scan. Otherwise each file shows the kind's next Side. */
const filed = (
  kind: SourceDocumentKind,
  files: readonly Readable[],
): Result<readonly Filed[], DepositRejection> => {
  const sides = SIDES[kind];
  const [first, ...rest] = files;
  const isScan =
    first !== undefined &&
    rest.length === 0 &&
    (first.format === "pdf" || sides.length === 0);
  return isScan
    ? ok([{ side: "scan", format: first.format, rectifyTo: undefined }])
    : all(files.map((file, index) => asSide(file, index, sides[index], sides)));
};

type Refusal = Exclude<
  Rectification["condition"],
  "rectified" | "low_resolution"
>;

const REFUSALS: Readonly<
  Record<Refusal, (file: number, real: RealSide) => DepositRejection>
> = {
  not_found: (file, real) => ({
    kind: "side_not_found",
    file,
    side: real.side,
    widthMm: real.widthMm,
    heightMm: real.heightMm,
  }),
  sideways: (file, real) => ({ kind: "sideways", file, side: real.side }),
  blurry: (file, real) => ({ kind: "blurry", file, side: real.side }),
  unreadable: (file) => ({ kind: "unsupported_format", file }),
};

/** What a photo's Rectification keeps: the Side cut out of it, which names the photo it came from, or why not. */
export const keptFrom = (
  real: RealSide,
  file: number,
  rectification: Rectification,
  photoHash: Hash,
): Result<Kept, DepositRejection> => {
  switch (rectification.condition) {
    case "rectified":
      return ok({
        side: real.side,
        format: "jpeg",
        content: rectification.content,
        rectifiedFrom: photoHash,
      });
    case "low_resolution":
      return err({
        kind: "low_resolution",
        file,
        side: real.side,
        dpi: rectification.dpi,
        minimumDpi: rectification.minimumDpi,
      });
    case "not_found":
    case "sideways":
    case "blurry":
    case "unreadable":
      return err(REFUSALS[rectification.condition](file, real));
  }
};

export const checkDeposit = (facts: {
  readonly allowed: boolean;
  readonly principalExists: boolean;
  readonly tooLarge: boolean;
  readonly kind: SourceDocumentKind;
  readonly files: readonly Inspected[];
}): Result<readonly Filed[], DepositRejection> =>
  gen(function* () {
    yield* unwrap(
      firstBroken<DepositRejection>([
        [!facts.allowed, { kind: "forbidden" }],
        [!facts.principalExists, { kind: "principal_not_found" }],
        [facts.tooLarge, { kind: "too_large" }],
      ]),
    );
    const files = yield* unwrap(
      all(facts.files.map((file, index) => readable(file, index))),
    );
    return yield* unwrap(filed(facts.kind, files));
  });

export const sourceDocumentDeposited = (
  document: SourceDocument,
  actor: Actor,
): SourceDocumentDeposited => ({
  type: "SourceDocumentDeposited",
  actor,
  details: {
    sourceDocumentId: document.id,
    principalId: document.principalId,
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
