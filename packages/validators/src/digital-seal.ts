import { z } from "zod";

import { PrincipalName, SourceDocumentKind } from "./custody.ts";
import { DigitalSealSignature, Instant, PublicKey } from "./encodings.ts";
import { IssuanceId } from "./ids.ts";
import { Purpose, Recipient } from "./statement.ts";

/**
 * What a Digital seal vouches for: what the paper copy says, so that a
 * reader can hold the two side by side. The vault signs it under the
 * `digital-seal` tag.
 */
export const DigitalSealMessage = z.strictObject({
  issuanceId: IssuanceId,
  principalName: PrincipalName,
  kind: SourceDocumentKind,
  purpose: Purpose,
  recipient: Recipient.optional(),
  issuedAt: Instant,
  expiresAt: Instant.optional(),
});
export type DigitalSealMessage = z.infer<typeof DigitalSealMessage>;

/** A Digital seal as its QR code holds it. */
export const DigitalSeal = z.strictObject({
  message: DigitalSealMessage,
  vaultKey: PublicKey,
  signature: DigitalSealSignature,
});
export type DigitalSeal = z.infer<typeof DigitalSeal>;
