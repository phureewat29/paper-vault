import { z } from "zod";

import { PrincipalName, SourceDocumentKind } from "./custody.ts";
import { Instant } from "./encodings.ts";
import { IssuanceId } from "./ids.ts";
import { Purpose, Recipient } from "./statement.ts";

/**
 * What a Digital seal vouches for: what the copy says, so that a reader can
 * hold the two side by side.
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
