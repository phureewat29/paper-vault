/**
 * The string put before every message hashed or signed as canonical JSON.
 * Only the owning context signs or hashes under its tag: `request` is
 * Access's, `attestation` is Issuance's, `audit` is Audit's.
 */
export const DOMAIN_TAGS = {
  request: "paper-vault/request/v1",
  attestation: "paper-vault/attestation/v1",
  audit: "paper-vault/audit/v1",
} as const;

export type DomainTag = keyof typeof DOMAIN_TAGS;
