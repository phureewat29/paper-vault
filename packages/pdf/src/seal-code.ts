import type { PDFOperator } from "@cantoo/pdf-lib";
import type { QrCodeGenerateResult } from "uqr";
import {
  concatTransformationMatrix,
  drawObject,
  fill,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  setFillingGrayscaleColor,
} from "@cantoo/pdf-lib";
import { encode } from "uqr";

import { round } from "./layout.ts";

/** What pages call the form that holds the QR code, which the Footer and the Watermark both show. */
export const SEAL_CODE = "SealCode";

/** The Digital seal as a QR code at error correction M, in the smallest version that holds it. */
export const qrOf = (digitalSeal: string): QrCodeGenerateResult =>
  encode(digitalSeal, { ecc: "M", border: 0 });

type Run = {
  readonly row: number;
  readonly column: number;
  readonly length: number;
};

const runLength = (modules: readonly boolean[], start: number): number => {
  const end = modules.indexOf(false, start);
  return (end === -1 ? modules.length : end) - start;
};

/** A run starts at a dark module whose left neighbour is not dark. */
const runsInRow = (modules: readonly boolean[], row: number): readonly Run[] =>
  modules.flatMap((dark, column) =>
    dark && modules[column - 1] !== true
      ? [{ row, column, length: runLength(modules, column) }]
      : [],
  );

/** The QR code at one unit a module, as rectangles, one per run of dark modules, in one path so no seams show between them. */
export const sealCodeOps = ({
  data,
  size,
}: QrCodeGenerateResult): readonly PDFOperator[] => [
  setFillingGrayscaleColor(0),
  ...data
    .flatMap((modules, row) => runsInRow(modules, row))
    .map(({ row, column, length }) =>
      rectangle(column, size - 1 - row, length, 1),
    ),
  fill(),
];

/** Draws the QR code with its lower left corner at a point, `module` points a module. */
export const sealCodeAt = (
  x: number,
  y: number,
  module: number,
): readonly PDFOperator[] => [
  pushGraphicsState(),
  concatTransformationMatrix(module, 0, 0, module, round(x), round(y)),
  drawObject(SEAL_CODE),
  popGraphicsState(),
];
