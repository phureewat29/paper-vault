import type {
  CheckName,
  DigitalSeal,
  EmbeddedProof,
  Hash,
  Instant,
  KeyId,
  PublicKey,
} from "@paper-vault/validators";

/** What offline verification worked out from the file alone. */
export type FileFacts = {
  readonly embedded: EmbeddedProof;
  readonly bodyHash: Hash;
  readonly embedsToTheFile: boolean;
  readonly signerKeyId: KeyId;
  readonly vaultKeyId: KeyId;
  readonly attestationVerifies: boolean;
  readonly countersignatureVerifies: boolean;
};

/** What the Registry holds about one Statement. */
export type RegistryFacts = {
  readonly vaultKey: PublicKey;
  readonly signer:
    | {
        readonly registeredAt: Instant;
        readonly revokedAt: Instant | undefined;
      }
    | undefined;
  readonly issuance:
    { readonly statementHash: Hash; readonly revoked: boolean } | undefined;
  readonly statementHash: Hash;
  readonly anchorEntry:
    | {
        readonly hash: Hash;
        readonly type: string;
        readonly issuanceId: string | undefined;
      }
    | undefined;
};

/** The Digital seal a photo or scan of a printed copy shows, checked against the key it carries. */
export type PaperFacts = {
  readonly digitalSeal: DigitalSeal;
  readonly digitalSealVerifies: boolean;
  readonly vaultKeyId: KeyId;
};

/** What the Registry holds about the Issuance a Digital seal names. */
export type PaperRegistryFacts = {
  readonly vaultKey: PublicKey;
  readonly issuance: { readonly revoked: boolean } | undefined;
};

export type Passes<Name extends CheckName> = Readonly<Record<Name, boolean>>;
