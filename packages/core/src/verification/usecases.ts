import type {
  Attestation,
  Check,
  Countersignature,
  CountersignMessage,
  DigitalSeal,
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
  isPdf,
  offlineChecks,
  paperChecks,
  paperRegistryChecks,
  paperVerdictOf,
  registryChecks,
  verdictOf,
} from "./services.ts";

/** What offline verification needs: functions over bytes and the Verifier's clock. It asks nobody. */
export type OfflinePorts = {
  /** The JSON value embedded in a PDF, or `undefined` when there is none. */
  readonly extract: (file: Uint8Array) => unknown;
  /** `undefined` when the bytes, which an altered file may give, are no PDF a proof can go into. */
  readonly embed: (
    body: Uint8Array,
    embedded: EmbeddedProof,
  ) => Uint8Array | undefined;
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
  /** The bytes of the QR codes a photo or scan shows. */
  readonly qrCodesIn: (image: Uint8Array) => Promise<readonly Uint8Array[]>;
  readonly readDigitalSeal: (bytes: Uint8Array) => DigitalSeal | undefined;
  /** Whether the seal's signature verifies under the vault key it carries. */
  readonly verifyDigitalSeal: (seal: DigitalSeal) => boolean;
  readonly clock: () => Instant;
};

type Registry = {
  readonly vaultKey: PublicKey;
  readonly signer: (keyId: KeyId) => RegistryFacts["signer"];
  /** A finalized or revoked Issuance. A prepared one is not yet issued. */
  readonly issuance: (
    id: IssuanceId,
  ) => { readonly statement: Statement; readonly revoked: boolean } | undefined;
  readonly entry: (index: number) => RegistryFacts["anchorEntry"];
};

export type RegistryPorts = OfflinePorts & { readonly registry: Registry };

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
  const issued = ports.embed(body, embedded);
  return {
    embedded,
    bodyHash: ports.hash(body),
    embedsToTheFile: issued !== undefined && sameBytes(issued, file),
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
  { hashStatement, registry }: RegistryPorts,
  { statement, proof }: EmbeddedProof,
): RegistryFacts => {
  const issuance = registry.issuance(statement.issuanceId);
  return {
    vaultKey: registry.vaultKey,
    signer: registry.signer(statement.signerKeyId),
    issuance: issuance && {
      statementHash: hashStatement(issuance.statement),
      revoked: issuance.revoked,
    },
    statementHash: hashStatement(statement),
    anchorEntry: registry.entry(proof.anchor.index),
  };
};

/** Of the Digital seals a photo shows, one that verifies, else the first. */
const paperFacts = async (
  ports: OfflinePorts,
  image: Uint8Array,
): Promise<PaperFacts | undefined> => {
  const facts = (await ports.qrCodesIn(image))
    .map(ports.readDigitalSeal)
    .filter((digitalSeal) => digitalSeal !== undefined)
    .map((digitalSeal) => ({
      digitalSeal,
      digitalSealVerifies: ports.verifyDigitalSeal(digitalSeal),
      vaultKeyId: ports.keyIdOf(digitalSeal.vaultKey),
    }));
  return (
    facts.find(({ digitalSealVerifies }) => digitalSealVerifies) ?? facts.at(0)
  );
};

/** The Checks beyond what the file alone shows: none offline, the Registry's with a vault. */
type Beyond = {
  readonly pdf: (embedded: EmbeddedProof | undefined) => readonly Check[];
  readonly paper: (facts: PaperFacts | undefined) => readonly Check[];
};

const pdfVerdict = (
  ports: OfflinePorts,
  beyond: Beyond,
  file: Uint8Array,
): Verdict => {
  const facts = fileFacts(ports, file);
  return verdictOf(
    [...offlineChecks(facts, ports.clock()), ...beyond.pdf(facts?.embedded)],
    facts,
  );
};

const paperVerdict = async (
  ports: OfflinePorts,
  beyond: Beyond,
  image: Uint8Array,
): Promise<Verdict> => {
  const facts = await paperFacts(ports, image);
  return paperVerdictOf(
    [...paperChecks(facts, ports.clock()), ...beyond.paper(facts)],
    facts,
  );
};

/** An issued PDF is checked by its embedded proof, a photo or scan of a printed copy by its Digital seal. */
const verify =
  (ports: OfflinePorts, beyond: Beyond) =>
  async (file: Uint8Array): Promise<Verdict> =>
    isPdf(file)
      ? pdfVerdict(ports, beyond, file)
      : paperVerdict(ports, beyond, file);

/** Needs no vault, no key and no network, so anyone can run it on any copy. */
export const verifyOffline = (ports: OfflinePorts) =>
  verify(ports, { pdf: () => [], paper: () => [] });

/** Offline verification, then what this vault's records say about the copy. */
export const verifyWithRegistry = (ports: RegistryPorts) =>
  verify(ports, {
    pdf: (embedded) =>
      registryChecks(embedded, embedded && registryFacts(ports, embedded)),
    paper: (facts) =>
      paperRegistryChecks(
        facts,
        facts && {
          vaultKey: ports.registry.vaultKey,
          issuance: ports.registry.issuance(
            facts.digitalSeal.message.issuanceId,
          ),
        },
      ),
  });
