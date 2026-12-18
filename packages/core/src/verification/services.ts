import type {
  Check,
  CheckName,
  EmbeddedProof,
  Instant,
  Verdict,
} from "@paper-vault/validators";
import {
  OFFLINE_CHECKS,
  PAPER_CHECKS,
  PAPER_REGISTRY_CHECKS,
  REGISTRY_CHECKS,
} from "@paper-vault/validators";

import type {
  FileFacts,
  PaperFacts,
  PaperRegistryFacts,
  Passes,
  RegistryFacts,
} from "./model.ts";

const checksOf = <Name extends CheckName>(
  names: readonly Name[],
  passes: Passes<Name> | undefined,
): readonly Check[] =>
  names.map((name) => ({ name, passed: passes?.[name] ?? false }));

const notExpired = (expiresAt: Instant | undefined, now: Instant): boolean =>
  expiresAt === undefined || now < expiresAt;

/** The vault key that countersigned is the one the Statement names. */
const countersigned = (facts: FileFacts): boolean =>
  facts.countersignatureVerifies &&
  facts.vaultKeyId === facts.embedded.statement.vaultKeyId;

// PDF 1.7, 7.5.2: the header may sit anywhere in the first 1024 bytes.
export const isPdf = (file: Uint8Array): boolean =>
  String.fromCharCode(...file.subarray(0, 1024)).includes("%PDF-");

/** A file whose proof cannot be read fails every Check. */
export const offlineChecks = (
  facts: FileFacts | undefined,
  now: Instant,
): readonly Check[] =>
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
      countersignature_valid: countersigned(facts),
      not_expired: notExpired(facts.embedded.statement.expiresAt, now),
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

/** A photo or scan with no Digital seal fails every Check. */
export const paperChecks = (
  facts: PaperFacts | undefined,
  now: Instant,
): readonly Check[] =>
  checksOf(
    PAPER_CHECKS,
    facts && {
      digital_seal_found: true,
      digital_seal_valid: facts.digitalSealVerifies,
      not_expired: notExpired(facts.digitalSeal.message.expiresAt, now),
    },
  );

export const paperRegistryChecks = (
  facts: PaperFacts | undefined,
  registry: PaperRegistryFacts | undefined,
): readonly Check[] =>
  checksOf(
    PAPER_REGISTRY_CHECKS,
    facts &&
      registry && {
        issued_by_this_vault: facts.digitalSeal.vaultKey === registry.vaultKey,
        recorded: registry.issuance !== undefined,
        not_revoked: registry.issuance?.revoked === false,
      },
  );

const valid = (checks: readonly Check[]): boolean =>
  checks.every((check) => check.passed);

/** The Verdict names the Issuance the file's proof names, and the vault key that countersigned it, so a Verifier can tell which copy it holds and whose. */
export const verdictOf = (
  checks: readonly Check[],
  facts: FileFacts | undefined,
): Verdict => ({
  valid: valid(checks),
  ...(facts === undefined
    ? {}
    : { issuanceId: facts.embedded.statement.issuanceId }),
  ...(facts !== undefined && countersigned(facts)
    ? { vaultKeyId: facts.vaultKeyId }
    : {}),
  checks: [...checks],
});

/** The Verdict on a paper copy also says what its Digital seal vouches for, when its signature verifies, for the Verifier to hold against the paper. */
export const paperVerdictOf = (
  checks: readonly Check[],
  facts: PaperFacts | undefined,
): Verdict => {
  const signed = facts?.digitalSealVerifies === true ? facts : undefined;
  return {
    valid: valid(checks),
    ...(facts === undefined
      ? {}
      : { issuanceId: facts.digitalSeal.message.issuanceId }),
    ...(signed === undefined
      ? {}
      : {
          vaultKeyId: signed.vaultKeyId,
          digitalSeal: signed.digitalSeal.message,
        }),
    checks: [...checks],
  };
};
