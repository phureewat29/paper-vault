import type { PDFDocument, PDFPage } from "@cantoo/pdf-lib";
import {
  concatTransformationMatrix,
  drawObject,
  PDFName,
  popGraphicsState,
  pushGraphicsState,
  setFillingRgbColor,
} from "@cantoo/pdf-lib";
import { memoize } from "es-toolkit";

import type { Glyph } from "./glyphs.ts";
import { filledOps, sarabun, shape } from "./glyphs.ts";
import { round } from "./layout.ts";

/** Red, green and blue, each from 0 to 1. */
export type Rgb = readonly [number, number, number];

export type Typesetter = {
  /** The width of `text` at `size` points. */
  readonly widthOf: (text: string, size: number) => number;
  /** Sets `text` on `page` at `size` points, with the left end of its baseline at (`x`, `y`). */
  readonly line: (
    page: PDFPage,
    text: string,
    size: number,
    x: number,
    y: number,
    colour?: Rgb,
  ) => void;
};

// A glyph's outline is kept in thousandths of an em, as in a Type 3 font: in ems, rounding to hundredths would bend its curves.
const UNITS = 1000;

const nameOf = ({ id }: Glyph) => `Sarabun${String(id)}`;

/**
 * Sets text in Sarabun on the pages of `document`, shaped as on a copy so
 * that Thai vowels and tone marks sit where they belong. Each glyph is
 * drawn once per document and placed wherever it appears: drawn in full
 * each time, a page of text took over 400 KB.
 */
export const typesetter = async (
  document: PDFDocument,
): Promise<Typesetter> => {
  const font = await sarabun();
  const { minX, minY, maxX, maxY } = font.bbox;
  const box = [minX, minY, maxX, maxY].map(
    (edge) => (edge / font.unitsPerEm) * UNITS,
  );
  const formOf = memoize(
    (glyph: Glyph) =>
      document.context.register(
        document.context.formXObject(
          [
            ...filledOps(glyph.outline, ([gx, gy]) => [
              round(gx * UNITS),
              round(gy * UNITS),
            ]),
          ],
          { BBox: box },
        ),
      ),
    { getCacheKey: ({ id }) => id },
  );
  return {
    widthOf: (text, size) => shape(font, text).advance * size,
    line: (page, text, size, x, y, [red, green, blue] = [0, 0, 0]) => {
      const glyphs = shape(font, text).glyphs.filter(
        ({ outline }) => outline.length > 0,
      );
      glyphs.forEach((glyph) =>
        page.node.setXObject(PDFName.of(nameOf(glyph)), formOf(glyph)),
      );
      page.pushOperators(
        pushGraphicsState(),
        setFillingRgbColor(red, green, blue),
        ...glyphs.flatMap((glyph) => [
          pushGraphicsState(),
          concatTransformationMatrix(
            size / UNITS,
            0,
            0,
            size / UNITS,
            round(x + glyph.x * size),
            round(y + glyph.y * size),
          ),
          drawObject(nameOf(glyph)),
          popGraphicsState(),
        ]),
        popGraphicsState(),
      );
    },
  };
};
