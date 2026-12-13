/**
 * The string put before every message the vault hashes or signs. Only the
 * owning context signs or hashes under its tag: `request` is Access's,
 * `attestation`, `countersign` and `digital-seal` are Issuance's, `audit` is
 * Audit's.
 */
export const DOMAIN_TAGS = {
  request: "paper-vault/request/v1",
  attestation: "paper-vault/attestation/v1",
  countersign: "paper-vault/countersign/v1",
  "digital-seal": "paper-vault/digital-seal/v1",
  audit: "paper-vault/audit/v1",
} as const;

export type DomainTag = keyof typeof DOMAIN_TAGS;
