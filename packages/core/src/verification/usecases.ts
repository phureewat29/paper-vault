import type {
  Check,
  Hash,
  Instant,
  IssuanceId,
  KeyId,
  PublicKey,
  Statement,
  Verdict,
} from "@paper-vault/validators";

import type { Copy, PdfSignatureFacts, SealFacts } from "./model.ts";
import { isPdf, offlineChecks, registryChecks, verdictOf } from "./services.ts";

/** What offline verification needs: functions over bytes and the Verifier's clock. It asks nobody. */
export type OfflinePorts = {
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

export type RegistryPorts = OfflinePorts & {
  readonly hash: (bytes: Uint8Array) => Hash;
  readonly registry: {
    readonly vaultKey: PublicKey;
    /** A finalized or revoked Issuance. A prepared one is not yet issued. */
    readonly issuance: (
      id: IssuanceId,
    ) =>
      { readonly statement: Statement; readonly revoked: boolean } | undefined;
  };
};

const pdfCopy = (ports: OfflinePorts, file: Uint8Array): Copy => {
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
  ports: OfflinePorts,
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

/** An issued PDF is checked by its PDF signature, a photo or scan of a printed copy by its Digital seal. */
const verify =
  (
    ports: OfflinePorts,
    /** The Checks beyond what the file alone shows. */
    beyond: (copy: Copy, file: Uint8Array) => readonly Check[],
  ) =>
  async (file: Uint8Array): Promise<Verdict> => {
    const copy = isPdf(file)
      ? pdfCopy(ports, file)
      : await paperCopy(ports, file);
    return verdictOf(
      copy,
      [...offlineChecks(copy, ports.clock()), ...beyond(copy, file)],
      ports.keyIdOf,
    );
  };

/** Needs no vault, no key and no network, so anyone can run it on any copy. */
export const verifyOffline = (ports: OfflinePorts) => verify(ports, () => []);

/** Offline verification, then what this vault's records say about the copy. */
export const verifyWithRegistry = ({
  hash,
  registry,
  ...ports
}: RegistryPorts) =>
  verify(ports, (copy, file) => {
    const found = copy.seal && registry.issuance(copy.seal.message.issuanceId);
    return registryChecks(copy, {
      vaultKey: registry.vaultKey,
      issuance: found && {
        revoked: found.revoked,
        sameBody:
          copy.kind === "paper" ||
          hash(file.subarray(0, found.statement.body.sizeBytes)) ===
            found.statement.body.hash,
      },
    });
  });
