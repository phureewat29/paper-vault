import { z } from "zod";

import {
  Attestation,
  Countersignature,
  Hash,
  Instant,
  KeyId,
  PublicKey,
  textLine,
} from "./encodings.ts";
import { HandwrittenSignatureId, IssuanceId, PrincipalId } from "./ids.ts";

export const MAX_OVERLAY_LINES = 6;
export const MAX_OVERLAY_LINE_LENGTH = 300;

export const OverlayLine = textLine(MAX_OVERLAY_LINE_LENGTH);
export const Purpose = textLine(200);
export const Recipient = textLine(200);

export const Position = z.strictObject({
  index: z.number().int().nonnegative(),
  entryHash: Hash,
});
export type Position = z.infer<typeof Position>;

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

/** The message the vault signs under the `countersign` tag. */
export const CountersignMessage = z.strictObject({
  statementHash: Hash,
  attestation: Attestation,
  signerKey: PublicKey,
  anchor: Position,
});
export type CountersignMessage = z.infer<typeof CountersignMessage>;

export const Proof = z.strictObject({
  v: z.literal(1),
  signerKey: PublicKey,
  attestation: Attestation,
  vaultKey: PublicKey,
  anchor: Position,
  countersignature: Countersignature,
});
export type Proof = z.infer<typeof Proof>;

/** What an issued PDF embeds. */
export const EmbeddedProof = z.strictObject({
  statement: Statement,
  proof: Proof,
});
export type EmbeddedProof = z.infer<typeof EmbeddedProof>;
