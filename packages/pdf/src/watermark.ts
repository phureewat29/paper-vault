import type { PDFOperator } from "@cantoo/pdf-lib";
import type { QrCodeGenerateResult } from "uqr";
import {
  popGraphicsState,
  pushGraphicsState,
  setGraphicsState,
} from "@cantoo/pdf-lib";

import { A4 } from "./layout.ts";
import { sealCodeAt } from "./seal-code.ts";

export const FAINT = "Faint";

/** Black at 5%, chosen by eye on a screen: words and pictures stay easy to read through it. Not measured on a printer. */
export const OPACITY = 0.05;

/** The square in the exact middle of the sheet that takes 30% of it. */
const SIDE = Math.sqrt(0.3 * A4.width * A4.height);

/** Lies over the copy, so that a picture put in its place breaks the pattern. */
export const watermarkOps = ({
  size,
}: QrCodeGenerateResult): readonly PDFOperator[] => [
  pushGraphicsState(),
  setGraphicsState(FAINT),
  ...sealCodeAt((A4.width - SIDE) / 2, (A4.height - SIDE) / 2, SIDE / size),
  popGraphicsState(),
];
