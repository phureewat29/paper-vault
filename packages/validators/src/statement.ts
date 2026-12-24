import { z } from "zod";

import { Hash, Instant, KeyId, textLine } from "./encodings.ts";
import { HandwrittenSignatureId, IssuanceId, PrincipalId } from "./ids.ts";

export const MAX_OVERLAY_LINES = 6;
export const MAX_OVERLAY_LINE_LENGTH = 300;

export const OverlayLine = textLine(MAX_OVERLAY_LINE_LENGTH);
// With a PrincipalName of 100 characters, all Thai, these still fit a QR code at error correction M.
export const Purpose = textLine(150);
export const Recipient = textLine(150);

export const Statement = z.strictObject({
  v: z.literal(1),
  issuanceId: IssuanceId,
  vaultKeyId: KeyId,
  signerKeyId: KeyId,
  principalId: PrincipalId,
  sourceDocumentHash: Hash,
  overlayLines: z.array(OverlayLine).min(1).max(MAX_OVERLAY_LINES),
  handwrittenSignature: z
    .strictObject({ id: HandwrittenSignatureId, hash: Hash })
    .optional(),
  purpose: Purpose,
  recipient: Recipient.optional(),
  issuedAt: Instant,
  expiresAt: Instant.optional(),
  body: z.strictObject({
    hash: Hash,
    sizeBytes: z.number().int().positive(),
    pageCount: z.number().int().positive(),
  }),
});
export type Statement = z.infer<typeof Statement>;

/** A Statement before its Body is composed. */
export type StatementDraft = Omit<Statement, "body">;
