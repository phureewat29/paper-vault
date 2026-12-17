import type {
  CheckName,
  DigitalSeal,
  DigitalSealMessage,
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
  readonly now: Instant;
};

/** The Digital seal a photo or scan of a printed copy shows, with what the Registry holds about the Issuance it names. */
export type PaperFacts = {
  readonly seal: DigitalSeal;
  readonly issuance:
    | { readonly message: DigitalSealMessage; readonly revoked: boolean }
    | undefined;
  /** The seal's MAC is the vault's over the message the Registry holds. */
  readonly sealVerifies: boolean;
  readonly vaultKeyId: KeyId;
  readonly now: Instant;
};

export type Passes<Name extends CheckName> = Readonly<Record<Name, boolean>>;
