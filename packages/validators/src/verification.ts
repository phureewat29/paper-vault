import { z } from "zod";

import { DigitalSealMessage } from "./digital-seal.ts";
import { KeyId } from "./encodings.ts";
import { IssuanceId } from "./ids.ts";

/** What an issued PDF proves from the file alone, at the Verifier's time. */
export const PDF_CHECKS = [
  "pdf_signature_found",
  "pdf_signature_valid",
  "file_unmodified",
  "digital_seal_valid",
  "not_expired",
] as const;

/** What a photo or scan of a printed copy proves from its Digital seal alone, at the Verifier's time. */
export const PAPER_CHECKS = [
  "digital_seal_found",
  "digital_seal_valid",
  "not_expired",
] as const;

/** What only the vault that issued a copy can tell. */
export const REGISTRY_CHECKS = [
  "issued_by_this_vault",
  "recorded",
  "not_revoked",
] as const;

export const CheckName = z.enum([
  ...PDF_CHECKS,
  ...PAPER_CHECKS,
  ...REGISTRY_CHECKS,
]);
export type CheckName = z.infer<typeof CheckName>;

export const Check = z.strictObject({ name: CheckName, passed: z.boolean() });
export type Check = z.infer<typeof Check>;

/**
 * `issuanceId` is what the copy's Digital seal names, there whenever it can
 * be read, even if a Check fails. `vaultKeyId` names the vault key whose
 * signature on the copy verifies: the PDF signature, or the paper's Digital
 * seal. It proves which key signed, so the Verifier holds it against a key
 * id they trust. `digitalSeal` is what the seal says, there whenever its
 * signature verifies.
 */
export const Verdict = z.strictObject({
  valid: z.boolean(),
  issuanceId: IssuanceId.optional(),
  vaultKeyId: KeyId.optional(),
  digitalSeal: DigitalSealMessage.optional(),
  checks: z.array(Check),
});
export type Verdict = z.infer<typeof Verdict>;

export const VerifyInput = z.strictObject({ contentBase64: z.base64() });
