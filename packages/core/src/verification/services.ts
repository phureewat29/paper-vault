import type { Instant, KeyId, PublicKey } from "@paper-vault/validators";

import type { Check, Copy, SealFacts, Verdict } from "./model.ts";

// Anywhere in the file, as some readers look for it: they would open a photo with a PDF behind it as that PDF.
export const isPdf = (file: Uint8Array): boolean =>
  Buffer.from(file.buffer, file.byteOffset, file.length).includes("%PDF-");

const notExpired = (seal: SealFacts | undefined, now: Instant): boolean =>
  seal !== undefined &&
  (seal.message.expiresAt === undefined || now < seal.message.expiresAt);

/**
 * Every Check on the copy. One that cannot run for want of a signature
 * counts as failed. In a PDF the seal counts only under the key that signed
 * the file, so a seal lifted from another vault's copy fails.
 */
const checksOn = (copy: Copy, now: Instant): readonly Check[] => {
  const { seal } = copy;
  switch (copy.kind) {
    case "pdf": {
      const { signature } = copy;
      return [
        { name: "pdf_signature_found", passed: signature !== undefined },
        { name: "pdf_signature_valid", passed: signature?.verifies === true },
        {
          name: "file_unmodified",
          passed: signature?.unmodified === true && signature.coversFile,
        },
        {
          name: "digital_seal_valid",
          passed:
            seal?.verifies === true && seal.vaultKey === signature?.vaultKey,
        },
        { name: "not_expired", passed: notExpired(seal, now) },
      ];
    }
    case "paper":
      return [
        { name: "digital_seal_found", passed: seal !== undefined },
        { name: "digital_seal_valid", passed: seal?.verifies === true },
        { name: "not_expired", passed: notExpired(seal, now) },
      ];
  }
};

/** What the copy proves at the Verifier's time, which Issuance it names, and which vault key signed it. */
export const verdictOn = (
  copy: Copy,
  now: Instant,
  keyIdOf: (key: PublicKey) => KeyId,
): Verdict => {
  const { seal } = copy;
  const signature = copy.kind === "pdf" ? copy.signature : seal;
  const checks = checksOn(copy, now);
  return {
    valid: checks.every(({ passed }) => passed),
    ...(seal === undefined ? {} : { issuanceId: seal.message.issuanceId }),
    ...(signature?.verifies === true
      ? { vaultKeyId: keyIdOf(signature.vaultKey) }
      : {}),
    ...(seal?.verifies === true ? { digitalSeal: seal.message } : {}),
    checks,
  };
};
