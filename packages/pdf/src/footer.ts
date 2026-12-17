import type { PDFHexString, PDFOperator } from "@cantoo/pdf-lib";
import type { QrCodeGenerateResult } from "uqr";
import { readFile } from "node:fs/promises";
import {
  beginText,
  endText,
  fill,
  moveText,
  rectangle,
  setFillingGrayscaleColor,
  setFontAndSize,
  showText,
} from "@cantoo/pdf-lib";
import { once } from "es-toolkit";
import { encode } from "uqr";

import type { StatementDraft } from "@paper-vault/validators";

import { A4, FOOTER_TOP, MARGIN } from "./layout.ts";

export const MONO = "Mono";

/**
 * JetBrains Mono, a monospaced typeface under the OFL, for the Footer's ids
 * and times. WOFF, not WOFF2: fontkit subsets by copying glyph data as
 * stored, and WOFF2 stores it transformed, which renders as nothing.
 */
export const jetBrainsMono = once(() =>
  readFile(
    new URL(
      import.meta
        .resolve("@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff"),
    ),
  ),
);

const TEXT_SIZE = 4.5;
const LEADING = 5.6;
const LABEL_WIDTH = 10;
// JetBrains Mono's capitals stand 730 of its 1000 units.
const CAP_HEIGHT = 0.73 * TEXT_SIZE;
// The QR code is as tall as the four lines, from the cap top of the first to the baseline of the last: 7.1 mm.
const SIDE = 3 * LEADING + CAP_HEIGHT;
// The 26 bytes of a Digital seal fill version 2, 25 modules, at error correction M.
const VERSION = 2;
// 0.28 mm, measured on phone-like photos: a full-size photo of the page reads, and so does a close-up of the foot.
const MODULE = SIDE / (17 + 4 * VERSION);
// 6.35 mm, clear of the edge a laser printer leaves blank.
const QR_BOTTOM = 18;

export const FOOTER_BOX = [0, 0, A4.width, FOOTER_TOP] as const;

type Run = {
  readonly row: number;
  readonly column: number;
  readonly length: number;
};

const field = (label: string, value: string) =>
  `${label.padEnd(LABEL_WIDTH)}${value}`;

/** What a reader needs to verify the copy, one field a line. */
export const footerLines = (statement: StatementDraft): readonly string[] => [
  field("Issuance", statement.issuanceId),
  field("Vault", statement.vaultKeyId),
  field("Issued", statement.issuedAt),
  field("Expires", statement.expiresAt ?? "none"),
];

/** The Digital seal as a QR code in byte mode, always version 2 at error correction M. */
export const qrOf = (digitalSeal: Uint8Array): QrCodeGenerateResult =>
  encode([...digitalSeal], {
    ecc: "M",
    minVersion: VERSION,
    maxVersion: VERSION,
    border: 0,
  });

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

/** The QR code as rectangles, one per run of dark modules, in one path so no seams show between them. */
const qrOps = (
  { data, size }: QrCodeGenerateResult,
  left: number,
): readonly PDFOperator[] => {
  const top = QR_BOTTOM + size * MODULE;
  return [
    setFillingGrayscaleColor(0),
    ...data
      .flatMap((modules, row) => runsInRow(modules, row))
      .map((run) =>
        rectangle(
          left + run.column * MODULE,
          top - (run.row + 1) * MODULE,
          run.length * MODULE,
          MODULE,
        ),
      ),
    fill(),
  ];
};

/** The lines and the QR code share a top and a bottom: the cap top of the first line and the baseline of the last. */
export const footerOps = (
  statement: StatementDraft,
  digitalSeal: Uint8Array,
  encodeText: (text: string) => PDFHexString,
): readonly PDFOperator[] => {
  const left = A4.width - MARGIN - SIDE;
  return [
    setFillingGrayscaleColor(0.15),
    beginText(),
    setFontAndSize(MONO, TEXT_SIZE),
    moveText(MARGIN, QR_BOTTOM + SIDE - CAP_HEIGHT),
    ...footerLines(statement).flatMap((line, index) => [
      ...(index === 0 ? [] : [moveText(0, -LEADING)]),
      showText(encodeText(line)),
    ]),
    endText(),
    ...qrOps(qrOf(digitalSeal), left),
  ];
};
