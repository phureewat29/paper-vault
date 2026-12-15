import type { PDFHexString, PDFOperator } from "@cantoo/pdf-lib";
import type { QrCodeGenerateResult } from "uqr";
import { readFile } from "node:fs/promises";
import {
  beginText,
  endText,
  fill,
  lineTo,
  moveText,
  moveTo,
  rectangle,
  setFillingGrayscaleColor,
  setFontAndSize,
  setLineWidth,
  setStrokingGrayscaleColor,
  showText,
  stroke,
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
// 0.32 mm, measured on phone-like photos: a whole page 1600 pixels wide reads every time, and at 0.30 mm one in three.
const MODULE = (0.32 * 72) / 25.4;
// The 83 bytes of a Digital seal fill version 5, 37 modules, at error correction M.
const VERSION = 5;
// 6.35 mm, clear of the edge a laser printer leaves blank.
const QR_BOTTOM = 18;
// The light margin a reader needs around the code: 4 modules.
const QUIET_ZONE = 4 * MODULE;
const RULE_WIDTH = 0.5;

/** The Footer's bounding box, which takes in the rule along its top. */
export const FOOTER_BOX = [0, 0, A4.width, FOOTER_TOP + RULE_WIDTH] as const;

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

/** The Digital seal as a QR code in byte mode, always version 5 at error correction M. */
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

/** The lines sit level with the middle of the QR code, and the rule stops short of its quiet zone. */
export const footerOps = (
  statement: StatementDraft,
  digitalSeal: Uint8Array,
  encodeText: (text: string) => PDFHexString,
): readonly PDFOperator[] => {
  const qr = qrOf(digitalSeal);
  const side = qr.size * MODULE;
  const left = A4.width - MARGIN - side;
  const lines = footerLines(statement);
  const firstBaseline =
    QR_BOTTOM + side / 2 + ((lines.length - 1) / 2) * LEADING - TEXT_SIZE / 3;
  return [
    setStrokingGrayscaleColor(0.6),
    setLineWidth(RULE_WIDTH),
    moveTo(MARGIN, FOOTER_TOP),
    lineTo(left - QUIET_ZONE, FOOTER_TOP),
    stroke(),
    setFillingGrayscaleColor(0.15),
    beginText(),
    setFontAndSize(MONO, TEXT_SIZE),
    moveText(MARGIN, firstBaseline),
    ...lines.flatMap((line, index) => [
      ...(index === 0 ? [] : [moveText(0, -LEADING)]),
      showText(encodeText(line)),
    ]),
    endText(),
    ...qrOps(qr, left),
  ];
};
