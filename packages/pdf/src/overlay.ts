import type { PDFOperator } from "@cantoo/pdf-lib";
import type { Font } from "fontkit";
import {
  closePath,
  fillEvenOdd,
  LineCapStyle,
  LineJoinStyle,
  lineTo,
  moveTo,
  setFillingRgbColor,
  setLineCap,
  setLineJoin,
  setLineWidth,
  setStrokingRgbColor,
  stroke,
} from "@cantoo/pdf-lib";
import { maxBy, sumBy } from "es-toolkit";

import type { Ink } from "@paper-vault/validators";

import type { Size } from "./layout.ts";
import { glyphOps, shape } from "./glyphs.ts";
import { round } from "./layout.ts";

const INK = [0.09, 0.18, 0.55] as const;
const LINE_SIZE = 24;
const CAPTION_SIZE = 14;
const MAX_LINE_WIDTH = 440;
const INK_BOX: Size = { width: 190, height: 72 };
const PEN_WIDTH = 1.6;
const GAP = 8;

/** Space above and below each line, in ems: within Sarabun's ascent and descent alone, stacked Thai marks of two lines touch. */
const LINE_PADDING = 0.14;

/** Something stacked in the overlay, drawn with its bottom-left corner at (`left`, `bottom`). */
type Piece = Size & {
  readonly draw: (left: number, bottom: number) => readonly PDFOperator[];
};

/** The overlay, centred on the origin and not yet tilted. */
export type Overlay = Size & { readonly ops: readonly PDFOperator[] };

/** A line of text at `size`, or smaller when it would be wider than the overlay allows. */
const textPiece = (font: Font, text: string, size: number): Piece => {
  const shaped = shape(font, text);
  const fitted = Math.min(size, MAX_LINE_WIDTH / shaped.advance);
  const padding = LINE_PADDING * fitted;
  return {
    width: shaped.advance * fitted,
    height: (shaped.ascent - shaped.descent) * fitted + 2 * padding,
    draw: (left, bottom) =>
      glyphOps(
        shaped,
        fitted,
        left,
        bottom + padding - shaped.descent * fitted,
      ),
  };
};

type Point = readonly [number, number];

/** A line goes to every point, the first among them: a dot has no other, and PDF paints no path without a line. */
const pathOps = (
  points: readonly Point[],
  place: (point: Point) => readonly [number, number],
): readonly PDFOperator[] => [
  ...points.slice(0, 1).map((point) => moveTo(...place(point))),
  ...points.map((point) => lineTo(...place(point))),
];

/**
 * Strokes are drawn with a pen; Outlines are filled even-odd, so that the
 * hole in a loop stays paper. Ink has y pointing down from the top-left
 * corner of its box; PDF has y pointing up.
 */
const inkPiece = (ink: Ink): Piece => {
  const scale = Math.min(
    INK_BOX.width / ink.width,
    INK_BOX.height / ink.height,
  );
  const width = ink.width * scale;
  const height = ink.height * scale;
  return {
    width,
    height,
    draw: (left, bottom) => {
      const place = ([x, y]: Point) =>
        [round(left + x * scale), round(bottom + height - y * scale)] as const;
      return "strokes" in ink
        ? [
            setLineWidth(PEN_WIDTH),
            setLineCap(LineCapStyle.Round),
            setLineJoin(LineJoinStyle.Round),
            ...ink.strokes.flatMap((points) => pathOps(points, place)),
            stroke(),
          ]
        : [
            ...ink.outlines.flatMap((points) => [
              ...pathOps(points, place),
              closePath(),
            ]),
            fillEvenOdd(),
          ];
    },
  };
};

const gap: Piece = { width: 0, height: GAP, draw: () => [] };

/** Stacks pieces top to bottom, each centred, around the origin. */
const stack = (pieces: readonly Piece[]): Overlay => {
  const width = maxBy(pieces, (piece) => piece.width)?.width ?? 0;
  const height = sumBy(pieces, (piece) => piece.height);
  const tops = pieces.reduce<readonly number[]>(
    (starts, piece) => [...starts, (starts.at(-1) ?? 0) + piece.height],
    [0],
  );
  return {
    width,
    height,
    ops: pieces.flatMap((piece, index) =>
      piece.draw(
        -piece.width / 2,
        height / 2 - (tops[index] ?? 0) - piece.height,
      ),
    ),
  };
};

/** The overlay lines, then the HandwrittenSignature when there is one, then the Caption, in ink. */
export const overlayOf = (
  font: Font,
  content: {
    readonly overlayLines: readonly string[];
    readonly ink: Ink | undefined;
    readonly caption: readonly string[];
  },
): Overlay => {
  const handwriting =
    content.ink === undefined ? [] : [inkPiece(content.ink), gap];
  const overlay = stack([
    ...content.overlayLines.map((line) => textPiece(font, line, LINE_SIZE)),
    gap,
    ...handwriting,
    ...content.caption.map((line) => textPiece(font, line, CAPTION_SIZE)),
  ]);
  return {
    ...overlay,
    ops: [
      setFillingRgbColor(...INK),
      setStrokingRgbColor(...INK),
      ...overlay.ops,
    ],
  };
};
