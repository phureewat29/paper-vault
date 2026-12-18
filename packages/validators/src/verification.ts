import { z } from "zod";

import { DigitalSealMessage } from "./digital-seal.ts";
import { KeyId } from "./encodings.ts";
import { IssuanceId } from "./ids.ts";

/** What an issued PDF proves from the file alone, at the Verifier's time. */
export const OFFLINE_CHECKS = [
  "proof_well_formed",
  "file_unmodified",
  "attestation_valid",
  "countersignature_valid",
  "not_expired",
] as const;

/** What only the vault that issued a PDF can tell. */
export const REGISTRY_CHECKS = [
  "issued_by_this_vault",
  "signer_registered",
  "recorded",
  "anchored",
  "not_revoked",
] as const;

/** What a photo or scan of a printed copy proves from its Digital seal alone, at the Verifier's time. */
export const PAPER_CHECKS = [
  "digital_seal_found",
  "digital_seal_valid",
  "not_expired",
] as const;

/** The Registry's checks that a Digital seal can answer: it names no signer and no anchor. */
export const PAPER_REGISTRY_CHECKS = [
  "issued_by_this_vault",
  "recorded",
  "not_revoked",
] as const satisfies readonly (typeof REGISTRY_CHECKS)[number][];

export const CheckName = z.enum([
  ...OFFLINE_CHECKS,
  ...REGISTRY_CHECKS,
  ...PAPER_CHECKS,
]);
export type CheckName = z.infer<typeof CheckName>;

export const Check = z.strictObject({ name: CheckName, passed: z.boolean() });
export type Check = z.infer<typeof Check>;

/**
 * `issuanceId` is what the file's proof or seal names, there whenever it can
 * be read, even if a Check fails. `vaultKeyId` names the vault key whose
 * signature on the copy verifies: the PDF's countersignature or the paper's
 * Digital seal. It proves which key signed, so the Verifier holds it against
 * a vault key they trust. `digitalSeal` is what the seal of a paper copy
 * says, there whenever its signature verifies.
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
export type VerifyInput = z.infer<typeof VerifyInput>;
