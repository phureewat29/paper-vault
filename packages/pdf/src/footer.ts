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

import { A4, MARGIN } from "./layout.ts";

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
// 0.28 mm, measured on phone-like photos: a full-size photo of the page reads, and so does a close-up of the foot.
const MODULE = 0.8;
// 6.35 mm, clear of the edge a laser printer leaves blank.
const QR_BOTTOM = 18;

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

/** The Digital seal as a QR code in byte mode at error correction M, in the smallest version that holds it. */
export const qrOf = (digitalSeal: Uint8Array): QrCodeGenerateResult =>
  encode([...digitalSeal], { ecc: "M", border: 0 });

const sideOf = ({ size }: QrCodeGenerateResult): number => size * MODULE;

/** The top of the QR code, which stands taller than the lines beside it: the Footer is as tall as its seal needs. */
export const footerTopOf = (qr: QrCodeGenerateResult): number =>
  QR_BOTTOM + sideOf(qr);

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

/** The QR code at the right margin, as rectangles, one per run of dark modules, in one path so no seams show between them. */
const qrOps = (qr: QrCodeGenerateResult): readonly PDFOperator[] => {
  const left = A4.width - MARGIN - sideOf(qr);
  const top = footerTopOf(qr);
  return [
    setFillingGrayscaleColor(0),
    ...qr.data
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

/** The lines and the QR code share a bottom: the baseline of the last line. */
export const footerOps = (
  statement: StatementDraft,
  qr: QrCodeGenerateResult,
  encodeText: (text: string) => PDFHexString,
): readonly PDFOperator[] => {
  const lines = footerLines(statement);
  return [
    setFillingGrayscaleColor(0.15),
    beginText(),
    setFontAndSize(MONO, TEXT_SIZE),
    moveText(MARGIN, QR_BOTTOM + (lines.length - 1) * LEADING),
    ...lines.flatMap((line, index) => [
      ...(index === 0 ? [] : [moveText(0, -LEADING)]),
      showText(encodeText(line)),
    ]),
    endText(),
    ...qrOps(qr),
  ];
};
