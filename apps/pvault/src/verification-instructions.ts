import type { KeyId } from "@paper-vault/validators";

/**
 * What to send with a copy, so that whoever gets it, or their AI, can check
 * it with standard tools alone. The key id belongs in the message and not
 * only on the copy, where a forger could print any.
 */
export const verificationInstructionsFor = (vaultKeyId: KeyId): string =>
  [
    "You can check this copy with any standard tool; it needs no Paper Vault and no web page.",
    "The PDF carries a PAdES signature over the whole file (ECDSA P-256 with SHA-256, certificate inside), which pdfsig, pyHanko and Adobe Acrobat read.",
    "On paper, the QR code is a JWT signed with the same key (ES256, public key in its header): its claims must match the printed words.",
    "It does not cover the picture of the document: only the PDF's signature shows that nobody changed that.",
    `The certificate is self-signed, so trust this number instead: the SHA-256 of the signer's public key (DER SubjectPublicKeyInfo) must be ${vaultKeyId}.`,
  ].join(" ");
