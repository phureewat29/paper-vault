import { z } from "zod";

import { Attestation, Instant, textLine } from "./encodings.ts";
import { HandwrittenSignatureId, IssuanceId, SourceDocumentId } from "./ids.ts";
import {
  MAX_OVERLAY_LINES,
  OverlayLine,
  Purpose,
  Recipient,
} from "./statement.ts";

/** Which HandwrittenSignature goes on the copy: one named by id, or none. Whoever asks for the copy decides each time. */
export const HandwrittenSignatureChoice = z.union(
  [z.literal("none"), HandwrittenSignatureId],
  { error: "Must be 'none' or hws_ followed by 32 hex digits" },
);
export type HandwrittenSignatureChoice = z.infer<
  typeof HandwrittenSignatureChoice
>;

export const CertifyRequest = z.strictObject({
  sourceDocumentId: SourceDocumentId,
  purpose: Purpose,
  recipient: Recipient.optional(),
  expiresAt: Instant.optional(),
  overlayLines: z.array(OverlayLine).min(1).max(MAX_OVERLAY_LINES).optional(),
  handwrittenSignature: HandwrittenSignatureChoice,
});
export type CertifyRequest = z.infer<typeof CertifyRequest>;

export const FinalizeInput = z.strictObject({
  issuanceId: IssuanceId,
  attestation: Attestation,
});
export type FinalizeInput = z.infer<typeof FinalizeInput>;

export const RevokeInput = z.strictObject({
  issuanceId: IssuanceId,
  reason: textLine(500),
});
export type RevokeInput = z.infer<typeof RevokeInput>;

export const Status = z.enum(["prepared", "finalized", "expired", "revoked"]);
export type Status = z.infer<typeof Status>;
