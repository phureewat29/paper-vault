import { z } from "zod";

import { PrincipalName, SourceDocumentKind } from "./custody.ts";
import { DigitalSealSignature, Instant, KeyId } from "./encodings.ts";
import { IssuanceId } from "./ids.ts";
import { Purpose, Recipient } from "./statement.ts";

/**
 * What a Digital seal vouches for: what the paper copy says, so that a
 * reader can hold the two side by side. The vault signs it under the
 * `digital-seal` tag, and rebuilds it from its own records to check a seal.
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

/** A Digital seal as its QR code holds it: the Issuance it names and the vault's signature over that Issuance's message. */
export const DigitalSeal = z.strictObject({
  issuanceId: IssuanceId,
  signature: DigitalSealSignature,
});
export type DigitalSeal = z.infer<typeof DigitalSeal>;

/** What a valid Digital seal vouches for, as a Verdict on a paper copy reports it, with the id of the vault key that signed it. */
export const DigitalSealView = DigitalSealMessage.extend({ vaultKeyId: KeyId });
export type DigitalSealView = z.infer<typeof DigitalSealView>;
