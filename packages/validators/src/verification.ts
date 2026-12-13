import { z } from "zod";

import { DigitalSealView } from "./digital-seal.ts";
import { IssuanceId } from "./ids.ts";

/** What an issued PDF proves from the file alone. */
export const OFFLINE_CHECKS = [
  "proof_well_formed",
  "file_unmodified",
  "attestation_valid",
  "countersignature_valid",
] as const;

export const REGISTRY_CHECKS = [
  "issued_by_this_vault",
  "signer_registered",
  "recorded",
  "anchored",
  "not_revoked",
  "not_expired",
] as const;

/** The Checks of a Digital seal itself. Its signature verifies only against the message the Registry rebuilds. */
export const SEAL_CHECKS = [
  "digital_seal_found",
  "digital_seal_valid",
] as const;

/** The Registry's checks that a Digital seal can answer: it names no signer and no anchor. */
export const SEAL_REGISTRY_CHECKS = [
  "recorded",
  "not_revoked",
  "not_expired",
] as const satisfies readonly (typeof REGISTRY_CHECKS)[number][];

export const CheckName = z.enum([
  ...OFFLINE_CHECKS,
  ...REGISTRY_CHECKS,
  ...SEAL_CHECKS,
]);
export type CheckName = z.infer<typeof CheckName>;

export const Check = z.strictObject({ name: CheckName, passed: z.boolean() });
export type Check = z.infer<typeof Check>;

/**
 * `issuanceId` is what the file's proof or seal names, there whenever it can
 * be read, even if a Check fails. `digitalSeal` is what the seal of a paper
 * copy says, there whenever the seal can be read.
 */
export const Verdict = z.strictObject({
  valid: z.boolean(),
  issuanceId: IssuanceId.optional(),
  checks: z.array(Check),
  digitalSeal: DigitalSealView.optional(),
});
export type Verdict = z.infer<typeof Verdict>;

export const VerifyInput = z.strictObject({ contentBase64: z.base64() });
export type VerifyInput = z.infer<typeof VerifyInput>;
