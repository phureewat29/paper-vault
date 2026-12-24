import type { Instant, KeyId, PublicKey } from "@paper-vault/validators";

import type { Copy, PdfSignatureFacts, SealFacts, Verdict } from "./model.ts";
import { isPdf, verdictOn } from "./services.ts";

/** Functions over bytes, and the Verifier's clock. */
export type VerificationPorts = {
  /** The PDF signature a file holds, and the bytes it covers. */
  readonly pdfSignatureIn: (pdf: Uint8Array) =>
    | {
        readonly contents: Uint8Array;
        readonly signedBytes: Uint8Array;
        readonly coversFile: boolean;
        readonly digitalSeal: string;
      }
    | undefined;
  readonly readPdfSignature: (
    contents: Uint8Array,
    signedBytes: Uint8Array,
  ) => Omit<PdfSignatureFacts, "coversFile"> | undefined;
  /** The text of the QR codes a photo or scan shows. */
  readonly qrCodesIn: (image: Uint8Array) => Promise<readonly string[]>;
  readonly readDigitalSeal: (text: string) => SealFacts | undefined;
  readonly keyIdOf: (key: PublicKey) => KeyId;
  readonly clock: () => Instant;
};

const pdfCopy = (ports: VerificationPorts, file: Uint8Array): Copy => {
  const found = ports.pdfSignatureIn(file);
  const read =
    found && ports.readPdfSignature(found.contents, found.signedBytes);
  return {
    kind: "pdf",
    signature: read && { ...read, coversFile: found.coversFile },
    seal: found && ports.readDigitalSeal(found.digitalSeal),
  };
};

/** Of the Digital seals a photo shows, one that verifies, else the first. */
const paperCopy = async (
  ports: VerificationPorts,
  image: Uint8Array,
): Promise<Copy> => {
  const seals = (await ports.qrCodesIn(image))
    .map(ports.readDigitalSeal)
    .filter((seal) => seal !== undefined);
  return {
    kind: "paper",
    seal: seals.find(({ verifies }) => verifies) ?? seals.at(0),
  };
};

/**
 * Checks an issued PDF by its PDF signature, and a photo or scan of a
 * printed copy by its Digital seal. It asks no vault, so anyone can run it
 * on any copy, and it cannot tell whether the copy was revoked.
 */
export const verify =
  (ports: VerificationPorts) =>
  async (file: Uint8Array): Promise<Verdict> =>
    verdictOn(
      isPdf(file) ? pdfCopy(ports, file) : await paperCopy(ports, file),
      ports.clock(),
      ports.keyIdOf,
    );
