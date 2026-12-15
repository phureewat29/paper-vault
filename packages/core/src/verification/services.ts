import type {
  Check,
  CheckName,
  DigitalSealView,
  EmbeddedProof,
  Verdict,
} from "@paper-vault/validators";
import {
  OFFLINE_CHECKS,
  REGISTRY_CHECKS,
  SEAL_CHECKS,
  SEAL_REGISTRY_CHECKS,
} from "@paper-vault/validators";

import type { FileFacts, PaperFacts, Passes, RegistryFacts } from "./model.ts";

const checksOf = <Name extends CheckName>(
  names: readonly Name[],
  passes: Passes<Name> | undefined,
): readonly Check[] =>
  names.map((name) => ({ name, passed: passes?.[name] ?? false }));

/** A file whose proof cannot be read fails every Check. */
export const offlineChecks = (facts: FileFacts | undefined): readonly Check[] =>
  checksOf(
    OFFLINE_CHECKS,
    facts && {
      proof_well_formed: true,
      file_unmodified:
        facts.bodyHash === facts.embedded.statement.body.hash &&
        facts.embedsToTheFile,
      attestation_valid:
        facts.attestationVerifies &&
        facts.signerKeyId === facts.embedded.statement.signerKeyId,
      countersignature_valid:
        facts.countersignatureVerifies &&
        facts.vaultKeyId === facts.embedded.statement.vaultKeyId,
    },
  );

const registryPasses = (
  { statement, proof }: EmbeddedProof,
  registry: RegistryFacts,
): Passes<(typeof REGISTRY_CHECKS)[number]> => {
  const { signer, issuance, anchorEntry } = registry;
  const revokedBeforeIssue =
    signer?.revokedAt !== undefined && signer.revokedAt <= statement.issuedAt;
  return {
    issued_by_this_vault: proof.vaultKey === registry.vaultKey,
    signer_registered:
      signer !== undefined &&
      signer.registeredAt <= statement.issuedAt &&
      !revokedBeforeIssue,
    recorded: issuance?.statementHash === registry.statementHash,
    anchored:
      anchorEntry?.hash === proof.anchor.entryHash &&
      anchorEntry.type === "IssuanceFinalized" &&
      anchorEntry.issuanceId === statement.issuanceId,
    not_revoked: issuance?.revoked === false,
    not_expired:
      statement.expiresAt === undefined || registry.now < statement.expiresAt,
  };
};

/** Without a readable proof there is nothing to look up, and every Check fails. */
export const registryChecks = (
  embedded: EmbeddedProof | undefined,
  registry: RegistryFacts | undefined,
): readonly Check[] =>
  checksOf(
    REGISTRY_CHECKS,
    embedded && registry && registryPasses(embedded, registry),
  );

/** A photo or scan with no Digital seal fails every Check, and so does a seal that names no Issuance of this vault. */
export const paperChecks = (facts: PaperFacts | undefined): readonly Check[] =>
  checksOf(
    [...SEAL_CHECKS, ...SEAL_REGISTRY_CHECKS],
    facts && {
      digital_seal_found: true,
      digital_seal_valid: facts.signatureVerifies,
      recorded: facts.issuance !== undefined,
      not_revoked: facts.issuance?.revoked === false,
      not_expired:
        facts.issuance !== undefined &&
        (facts.issuance.message.expiresAt === undefined ||
          facts.now < facts.issuance.message.expiresAt),
    },
  );

const valid = (checks: readonly Check[]): boolean =>
  checks.every((check) => check.passed);

/** The Verdict names the Issuance the file's proof names, so a Verifier can tell which copy it holds. */
export const verdictOf = (
  checks: readonly Check[],
  embedded: EmbeddedProof | undefined,
): Verdict => ({
  valid: valid(checks),
  ...(embedded === undefined
    ? {}
    : { issuanceId: embedded.statement.issuanceId }),
  checks: [...checks],
});

/** What a seal whose signature verifies vouches for: only then is the vault's record the paper's. */
const vouchedFor = (facts: PaperFacts): DigitalSealView | undefined =>
  facts.signatureVerifies
    ? facts.issuance && {
        ...facts.issuance.message,
        vaultKeyId: facts.vaultKeyId,
      }
    : undefined;

/** The Verdict on a paper copy also says what its Digital seal vouches for, for the Verifier to hold against the paper. */
export const paperVerdictOf = (
  checks: readonly Check[],
  facts: PaperFacts | undefined,
): Verdict => {
  const digitalSeal = facts && vouchedFor(facts);
  return {
    valid: valid(checks),
    ...(facts === undefined ? {} : { issuanceId: facts.seal.issuanceId }),
    ...(digitalSeal === undefined ? {} : { digitalSeal }),
    checks: [...checks],
  };
};
