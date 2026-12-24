import type { DigitalSealMessage, PublicKey } from "@paper-vault/validators";

/** A signature on a copy, checked against the vault key it carries. */
type Signed = {
  readonly vaultKey: PublicKey;
  readonly verifies: boolean;
};

export type SealFacts = Signed & { readonly message: DigitalSealMessage };

export type PdfSignatureFacts = Signed & {
  /** Whether the bytes it covers still have the hash that was signed. */
  readonly unmodified: boolean;
  /** Whether it covers the whole file, with nothing added after it. */
  readonly coversFile: boolean;
};

/** What a copy shows by itself: an issued PDF its PDF signature and the Digital seal in it, a photo or scan of a printed one its Digital seal. */
export type Copy =
  | {
      readonly kind: "pdf";
      readonly signature: PdfSignatureFacts | undefined;
      readonly seal: SealFacts | undefined;
    }
  | { readonly kind: "paper"; readonly seal: SealFacts | undefined };

/** What the vault holds about the Issuance a copy names. */
export type RegistryFacts = {
  readonly vaultKey: PublicKey;
  readonly issuance:
    | {
        readonly revoked: boolean;
        /** Whether a PDF holds the Body it issued. Paper has no Body to compare. */
        readonly sameBody: boolean;
      }
    | undefined;
};
