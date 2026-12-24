import type { PDFHexString, PDFOperator } from "@cantoo/pdf-lib";
import type { QrCodeGenerateResult } from "uqr";
import { readFile } from "node:fs/promises";
import {
  beginText,
  endText,
  moveText,
  setFillingGrayscaleColor,
  setFontAndSize,
  showText,
} from "@cantoo/pdf-lib";
import { once } from "es-toolkit";

import type { StatementDraft } from "@paper-vault/validators";

import { A4, MARGIN } from "./layout.ts";
import { sealCodeAt } from "./seal-code.ts";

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

const field = (label: string, value: string) =>
  `${label.padEnd(LABEL_WIDTH)}${value}`;

/**
 * Names both signatures by their standards and says what the vault's key id
 * is, so that whoever has only the paper knows what to check and with what.
 */
const VERIFY =
  "QR code: JWT, ES256, key in its header. PDF: PAdES. Vault: SHA-256 of that key's SubjectPublicKeyInfo. Watermark: the QR code again.";

/** What a reader needs to verify the copy, one field a line. */
export const footerLines = (statement: StatementDraft): readonly string[] => [
  field("Issuance", statement.issuanceId),
  field("Vault", statement.vaultKeyId),
  field("Issued", statement.issuedAt),
  field("Expires", statement.expiresAt ?? "none"),
  field("Verify", VERIFY),
];

const sideOf = ({ size }: QrCodeGenerateResult): number => size * MODULE;

/** The top of the QR code, which stands taller than the lines beside it: the Footer is as tall as its seal needs. */
export const footerTopOf = (qr: QrCodeGenerateResult): number =>
  QR_BOTTOM + sideOf(qr);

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
    ...sealCodeAt(A4.width - MARGIN - sideOf(qr), QR_BOTTOM, MODULE),
  ];
};
