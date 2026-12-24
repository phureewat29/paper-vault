import type { VerificationPorts } from "@paper-vault/core/verification";
import {
  keyIdOf,
  readDigitalSeal,
  readPdfSignature,
} from "@paper-vault/crypto";
import { qrCodesIn } from "@paper-vault/imaging";
import { pdfSignatureIn } from "@paper-vault/pdf";
import { instantOf } from "@paper-vault/validators";

/** All a Verifier needs: no vault, no key, no account, no network. */
export const verificationPorts: VerificationPorts = {
  pdfSignatureIn,
  readPdfSignature,
  qrCodesIn,
  readDigitalSeal,
  keyIdOf,
  clock: () => instantOf(Date.now()),
};
