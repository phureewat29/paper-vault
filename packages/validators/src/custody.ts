import { z } from "zod";

import { textLine } from "./encodings.ts";
import { PrincipalId } from "./ids.ts";

export const PrincipalKind = z.enum(["person", "company"]);
export type PrincipalKind = z.infer<typeof PrincipalKind>;

/** Append a new kind, never reorder: a Digital seal stores a kind by its place in this list. */
export const SourceDocumentKind = z.enum([
  "national_id",
  "driving_license",
  "passport",
  "house_registration",
  "land_title_deed",
  "bank_passbook",
  "company_certificate",
  "other",
]);
export type SourceDocumentKind = z.infer<typeof SourceDocumentKind>;

/** One face of an original, or `scan` for a file that already shows whole sheets. */
export const Side = z.enum([
  "front",
  "back",
  "data_page",
  "first_page",
  "name_page",
  "scan",
]);
export type Side = z.infer<typeof Side>;

/** No kind of SourceDocument has more Sides than this. */
export const MAX_SIDES = 2;

export const Format = z.enum(["png", "jpeg", "pdf"]);
export type Format = z.infer<typeof Format>;

export const Label = textLine(100);

export const PrincipalName = textLine(200);

export const MAX_SOURCE_DOCUMENT_BYTES = 25 * 1024 * 1024;

const Point = z.tuple([z.number(), z.number()]);

/** A HandwrittenSignature drawn with a pen: its pen paths, inside a box of the given size. */
export const Strokes = z.strictObject({
  width: z.number().positive(),
  height: z.number().positive(),
  strokes: z.array(z.array(Point).min(1)).min(1),
});
export type Strokes = z.infer<typeof Strokes>;

/** A HandwrittenSignature traced from a photo: the closed outlines of its ink, filled even-odd so that holes stay open. */
export const Outlines = z.strictObject({
  width: z.number().positive(),
  height: z.number().positive(),
  outlines: z.array(z.array(Point).min(3)).min(1),
});
export type Outlines = z.infer<typeof Outlines>;

/** What a HandwrittenSignature puts on paper. */
export const Ink = z.union([Strokes, Outlines]);
export type Ink = z.infer<typeof Ink>;

export const DepositInput = z.strictObject({
  principalId: PrincipalId,
  kind: SourceDocumentKind,
  label: Label,
  contentsBase64: z.array(z.base64()).min(1).max(MAX_SIDES),
});
export type DepositInput = z.infer<typeof DepositInput>;
