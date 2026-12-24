import type {
  DigitalSealMessage,
  IssuanceId,
  KeyId,
  PublicKey,
} from "@paper-vault/validators";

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

type CheckName =
  | "pdf_signature_found"
  | "pdf_signature_valid"
  | "file_unmodified"
  | "digital_seal_found"
  | "digital_seal_valid"
  | "not_expired";

export type Check = { readonly name: CheckName; readonly passed: boolean };

/**
 * `issuanceId` is what the copy's Digital seal names, there whenever it can
 * be read, even if a Check fails. `vaultKeyId` names the vault key whose
 * signature on the copy verifies: the PDF signature, or the paper's Digital
 * seal. It proves which key signed, so the Verifier holds it against a key
 * id they trust. `digitalSeal` is what the seal says, there whenever its
 * signature verifies.
 */
export type Verdict = {
  readonly valid: boolean;
  readonly issuanceId?: IssuanceId;
  readonly vaultKeyId?: KeyId;
  readonly digitalSeal?: DigitalSealMessage;
  readonly checks: readonly Check[];
};
