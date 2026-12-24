import type {
  Check,
  CheckName,
  Instant,
  KeyId,
  PublicKey,
  Verdict,
} from "@paper-vault/validators";
import {
  PAPER_CHECKS,
  PDF_CHECKS,
  REGISTRY_CHECKS,
} from "@paper-vault/validators";

import type { Copy, RegistryFacts, SealFacts } from "./model.ts";

/** A Check that could not run for want of a signature counts as failed. */
const checksOf = <Name extends CheckName>(
  names: readonly Name[],
  passes: Readonly<Record<Name, boolean>>,
): readonly Check[] => names.map((name) => ({ name, passed: passes[name] }));

const notExpired = (seal: SealFacts | undefined, now: Instant): boolean =>
  seal !== undefined &&
  (seal.message.expiresAt === undefined || now < seal.message.expiresAt);

// Anywhere in the file, as some readers look for it: they would open a photo with a PDF behind it as that PDF.
export const isPdf = (file: Uint8Array): boolean =>
  Buffer.from(file.buffer, file.byteOffset, file.length).includes("%PDF-");

/**
 * What the copy shows by itself, at the Verifier's time. In a PDF the seal
 * counts only under the key that signed the file, so a seal lifted from
 * another vault's copy fails.
 */
export const offlineChecks = (copy: Copy, now: Instant): readonly Check[] => {
  const { seal } = copy;
  switch (copy.kind) {
    case "pdf":
      return checksOf(PDF_CHECKS, {
        pdf_signature_found: copy.signature !== undefined,
        pdf_signature_valid: copy.signature?.verifies === true,
        file_unmodified:
          copy.signature?.unmodified === true && copy.signature.coversFile,
        digital_seal_valid:
          seal?.verifies === true && seal.vaultKey === copy.signature?.vaultKey,
        not_expired: notExpired(seal, now),
      });
    case "paper":
      return checksOf(PAPER_CHECKS, {
        digital_seal_found: seal !== undefined,
        digital_seal_valid: seal?.verifies === true,
        not_expired: notExpired(seal, now),
      });
  }
};

/** The signature that stands for the whole copy: the PDF's, or the seal on paper. */
const signatureOf = (copy: Copy) =>
  copy.kind === "pdf" ? copy.signature : copy.seal;

export const registryChecks = (
  copy: Copy,
  { vaultKey, issuance }: RegistryFacts,
): readonly Check[] =>
  checksOf(REGISTRY_CHECKS, {
    issued_by_this_vault: signatureOf(copy)?.vaultKey === vaultKey,
    recorded: issuance?.sameBody === true,
    not_revoked: issuance?.revoked === false,
  });

/** Names the Issuance the seal names, the vault key whose signature verifies, and what the seal vouches for, so a Verifier can tell which copy it holds and whose. */
export const verdictOf = (
  copy: Copy,
  checks: readonly Check[],
  keyIdOf: (key: PublicKey) => KeyId,
): Verdict => {
  const { seal } = copy;
  const signature = signatureOf(copy);
  return {
    valid: checks.every((check) => check.passed),
    ...(seal === undefined ? {} : { issuanceId: seal.message.issuanceId }),
    ...(signature?.verifies === true
      ? { vaultKeyId: keyIdOf(signature.vaultKey) }
      : {}),
    ...(seal?.verifies === true ? { digitalSeal: seal.message } : {}),
    checks: [...checks],
  };
};
