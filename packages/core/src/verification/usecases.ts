import type {
  Attestation,
  Countersignature,
  CountersignMessage,
  DigitalSeal,
  DigitalSealMessage,
  Hash,
  Instant,
  IssuanceId,
  KeyId,
  PublicKey,
  Statement,
  Verdict,
} from "@paper-vault/validators";
import { EmbeddedProof } from "@paper-vault/validators";

import type { FileFacts, PaperFacts, RegistryFacts } from "./model.ts";
import {
  offlineChecks,
  paperChecks,
  paperVerdictOf,
  registryChecks,
  verdictOf,
} from "./services.ts";

/** Pure functions over bytes: offline verification asks nobody. */
export type OfflinePorts = {
  /** The JSON value embedded in a PDF, or `undefined` when there is none. */
  readonly extract: (file: Uint8Array) => unknown;
  readonly embed: (body: Uint8Array, embedded: EmbeddedProof) => Uint8Array;
  readonly hash: (bytes: Uint8Array) => Hash;
  readonly hashStatement: (statement: Statement) => Hash;
  readonly keyIdOf: (key: PublicKey) => KeyId;
  readonly verifyAttestation: (
    statement: Statement,
    attestation: Attestation,
    signerKey: PublicKey,
  ) => boolean;
  readonly verifyCountersignature: (
    message: CountersignMessage,
    countersignature: Countersignature,
    vaultKey: PublicKey,
  ) => boolean;
};

type Registry = {
  readonly vaultKey: PublicKey;
  readonly signer: (keyId: KeyId) => RegistryFacts["signer"];
  /** A finalized or revoked Issuance. A prepared one is not yet issued. */
  readonly issuance: (
    id: IssuanceId,
  ) => { readonly statement: Statement; readonly revoked: boolean } | undefined;
  /** What the Digital seal of a finalized or revoked Issuance vouches for. */
  readonly digitalSealMessage: (
    id: IssuanceId,
  ) => DigitalSealMessage | undefined;
  readonly entry: (index: number) => RegistryFacts["anchorEntry"];
  readonly clock: () => Instant;
};

export type RegistryPorts = OfflinePorts & {
  readonly registry: Registry;
  /** The bytes of the QR codes a photo or scan shows. */
  readonly qrCodesIn: (image: Uint8Array) => Promise<readonly Uint8Array[]>;
  readonly readDigitalSeal: (bytes: Uint8Array) => DigitalSeal | undefined;
  /** Whether the seal's MAC is the vault's over `message`: the vault holds the key. */
  readonly verifyDigitalSeal: (
    message: DigitalSealMessage,
    seal: DigitalSeal,
  ) => boolean;
};

const sameBytes = (left: Uint8Array, right: Uint8Array): boolean =>
  left.length === right.length &&
  left.every((byte, index) => byte === right[index]);

const factsOf = (
  ports: OfflinePorts,
  file: Uint8Array,
  embedded: EmbeddedProof,
): FileFacts => {
  const { statement, proof } = embedded;
  const body = file.subarray(0, statement.body.sizeBytes);
  return {
    embedded,
    bodyHash: ports.hash(body),
    embedsToTheFile: sameBytes(ports.embed(body, embedded), file),
    signerKeyId: ports.keyIdOf(proof.signerKey),
    vaultKeyId: ports.keyIdOf(proof.vaultKey),
    attestationVerifies: ports.verifyAttestation(
      statement,
      proof.attestation,
      proof.signerKey,
    ),
    countersignatureVerifies: ports.verifyCountersignature(
      {
        statementHash: ports.hashStatement(statement),
        attestation: proof.attestation,
        signerKey: proof.signerKey,
        anchor: proof.anchor,
      },
      proof.countersignature,
      proof.vaultKey,
    ),
  };
};

const fileFacts = (
  ports: OfflinePorts,
  file: Uint8Array,
): FileFacts | undefined => {
  const parsed = EmbeddedProof.safeParse(ports.extract(file));
  return parsed.success ? factsOf(ports, file, parsed.data) : undefined;
};

const registryFacts = (
  ports: RegistryPorts,
  { statement, proof }: EmbeddedProof,
): RegistryFacts => {
  const { registry } = ports;
  const issuance = registry.issuance(statement.issuanceId);
  return {
    vaultKey: registry.vaultKey,
    signer: registry.signer(statement.signerKeyId),
    issuance: issuance && {
      statementHash: ports.hashStatement(issuance.statement),
      revoked: issuance.revoked,
    },
    statementHash: ports.hashStatement(statement),
    anchorEntry: registry.entry(proof.anchor.index),
    now: registry.clock(),
  };
};

// PDF 1.7, 7.5.2: the header may sit anywhere in the first 1024 bytes.
const isPdf = (file: Uint8Array): boolean =>
  String.fromCharCode(...file.subarray(0, 1024)).includes("%PDF-");

const paperFactsOf = (ports: RegistryPorts, seal: DigitalSeal): PaperFacts => {
  const { registry } = ports;
  const message = registry.digitalSealMessage(seal.issuanceId);
  const issuance = registry.issuance(seal.issuanceId);
  return {
    seal,
    issuance: message && issuance && { message, revoked: issuance.revoked },
    sealVerifies:
      message !== undefined && ports.verifyDigitalSeal(message, seal),
    vaultKeyId: ports.keyIdOf(registry.vaultKey),
    now: registry.clock(),
  };
};

/** Of the Digital seals a photo shows, one that verifies, else the first. */
const paperFacts = async (
  ports: RegistryPorts,
  image: Uint8Array,
): Promise<PaperFacts | undefined> => {
  const facts = (await ports.qrCodesIn(image))
    .map(ports.readDigitalSeal)
    .filter((seal) => seal !== undefined)
    .map((seal) => paperFactsOf(ports, seal));
  return facts.find(({ sealVerifies }) => sealVerifies) ?? facts.at(0);
};

const pdfVerdict = (ports: RegistryPorts, file: Uint8Array): Verdict => {
  const facts = fileFacts(ports, file);
  return verdictOf(
    [
      ...offlineChecks(facts),
      ...registryChecks(
        facts?.embedded,
        facts && registryFacts(ports, facts.embedded),
      ),
    ],
    facts?.embedded,
  );
};

const paperVerdict = async (
  ports: RegistryPorts,
  image: Uint8Array,
): Promise<Verdict> => {
  const facts = await paperFacts(ports, image);
  return paperVerdictOf(paperChecks(facts), facts);
};

export const verifyOffline =
  (ports: OfflinePorts) =>
  (file: Uint8Array): Verdict => {
    const facts = fileFacts(ports, file);
    return verdictOf(offlineChecks(facts), facts?.embedded);
  };

/**
 * Verifies an issued PDF by its embedded proof, or a photo or scan of a
 * printed copy by its Digital seal against what this vault issued.
 */
export const verifyWithRegistry =
  (ports: RegistryPorts) =>
  async (file: Uint8Array): Promise<Verdict> =>
    isPdf(file) ? pdfVerdict(ports, file) : paperVerdict(ports, file);
