import type { PDFOperator } from "@cantoo/pdf-lib";
import type { Font, PathCommand } from "fontkit";
import { readFile } from "node:fs/promises";
import {
  appendBezierCurve,
  closePath,
  fill,
  lineTo,
  moveTo,
} from "@cantoo/pdf-lib";
import { invariant, once, zip } from "es-toolkit";
import { create } from "fontkit";

import { round } from "./layout.ts";

/** Sarabun, a Thai typeface under the OFL that also covers Latin. */
export const sarabun = once(async (): Promise<Font> => {
  const font = create(
    await readFile(new URL("../assets/Sarabun-Regular.ttf", import.meta.url)),
  );
  invariant("layout" in font, "Sarabun-Regular.ttf is a font collection");
  return font;
});

type Point = readonly [number, number];

/** One piece of a glyph outline. Quadratic curves are already raised to cubic, the only kind PDF draws. */
type Segment =
  | { readonly kind: "move" | "line"; readonly to: Point }
  | {
      readonly kind: "curve";
      readonly c1: Point;
      readonly c2: Point;
      readonly to: Point;
    }
  | { readonly kind: "close" };

/** One glyph of a shaped line: its outline about its own origin, which sits at (`x`, `y`) along the line. */
export type Glyph = {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly outline: readonly Segment[];
};

/** A line of text as the font shapes it, in ems, with the origin at the left end of the baseline. */
type Shaped = {
  readonly advance: number;
  readonly ascent: number;
  readonly descent: number;
  readonly glyphs: readonly Glyph[];
};

type Trace = {
  readonly segments: readonly Segment[];
  readonly current: Point;
  readonly start: Point;
};

const towards = (from: Point, control: Point): Point => [
  from[0] + (2 / 3) * (control[0] - from[0]),
  from[1] + (2 / 3) * (control[1] - from[1]),
];

const pointsOf = (
  args: readonly number[],
  at: (x: number, y: number) => Point,
) =>
  Array.from({ length: Math.floor(args.length / 2) }, (_, index) =>
    at(args[2 * index] ?? 0, args[2 * index + 1] ?? 0),
  );

const traceStep = (
  trace: Trace,
  command: PathCommand["command"],
  points: readonly Point[],
): Trace => {
  const [first = trace.current, second = first, third = second] = points;
  const steps: Record<PathCommand["command"], () => Trace> = {
    moveTo: () => ({
      segments: [...trace.segments, { kind: "move", to: first }],
      current: first,
      start: first,
    }),
    lineTo: () => ({
      ...trace,
      segments: [...trace.segments, { kind: "line", to: first }],
      current: first,
    }),
    quadraticCurveTo: () => ({
      ...trace,
      segments: [
        ...trace.segments,
        {
          kind: "curve",
          c1: towards(trace.current, first),
          c2: towards(second, first),
          to: second,
        },
      ],
      current: second,
    }),
    bezierCurveTo: () => ({
      ...trace,
      segments: [
        ...trace.segments,
        { kind: "curve", c1: first, c2: second, to: third },
      ],
      current: third,
    }),
    closePath: () => ({
      ...trace,
      segments: [...trace.segments, { kind: "close" }],
      current: trace.start,
    }),
  };
  return steps[command]();
};

const outlineOf = (
  commands: readonly PathCommand[],
  at: (x: number, y: number) => Point,
): readonly Segment[] =>
  commands.reduce<Trace>(
    (trace, { command, args }) => traceStep(trace, command, pointsOf(args, at)),
    { segments: [], current: [0, 0], start: [0, 0] },
  ).segments;

/** Shapes `text` with the font's GSUB and GPOS rules, which place Thai vowels and tone marks. */
export const shape = (font: Font, text: string): Shaped => {
  const em = 1 / font.unitsPerEm;
  const run = font.layout(text);
  const pens = run.positions.reduce<readonly number[]>(
    (starts, position) => [...starts, (starts.at(-1) ?? 0) + position.xAdvance],
    [0],
  );
  const glyphs = zip(run.glyphs, run.positions).map(
    ([glyph, position], index): Glyph => ({
      id: glyph.id,
      x: ((pens[index] ?? 0) + position.xOffset) * em,
      y: position.yOffset * em,
      outline: outlineOf(glyph.path.commands, (gx, gy) => [gx * em, gy * em]),
    }),
  );
  return {
    advance: (pens.at(-1) ?? 0) * em,
    ascent: font.ascent * em,
    descent: font.descent * em,
    glyphs,
  };
};

const segmentOps = (
  segment: Segment,
  at: (point: Point) => Point,
): PDFOperator => {
  switch (segment.kind) {
    case "move":
      return moveTo(...at(segment.to));
    case "line":
      return lineTo(...at(segment.to));
    case "curve":
      return appendBezierCurve(
        ...at(segment.c1),
        ...at(segment.c2),
        ...at(segment.to),
      );
    case "close":
      return closePath();
  }
};

/** Fills `outline`, each of its points placed by `at`. */
export const filledOps = (
  outline: readonly Segment[],
  at: (point: Point) => Point,
): readonly PDFOperator[] => [
  ...outline.map((segment) => segmentOps(segment, at)),
  fill(),
];

/** Fills each glyph of `shaped` at `size` points, with the left end of the baseline at (`x`, `y`). */
export const glyphOps = (
  shaped: Shaped,
  size: number,
  x: number,
  y: number,
): readonly PDFOperator[] =>
  shaped.glyphs
    .filter(({ outline }) => outline.length > 0)
    .flatMap((glyph) =>
      filledOps(glyph.outline, ([gx, gy]) => [
        round(x + (glyph.x + gx) * size),
        round(y + (glyph.y + gy) * size),
      ]),
    );
