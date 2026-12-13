import { ed25519 } from "@noble/curves/ed25519.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { attempt } from "es-toolkit";

import type {
  CountersignMessage,
  DigitalSeal,
  DigitalSealMessage,
  DomainTag,
  PrivateKey,
  PublicKey,
  RequestMessage,
  Statement,
} from "@paper-vault/validators";
import {
  Attestation,
  Countersignature,
  DigitalSealSignature,
  DOMAIN_TAGS,
  RequestSignature,
} from "@paper-vault/validators";

import { canonicalBytes } from "./canonical-json.ts";
import { fromBase64Url, toBase64Url } from "./encoding.ts";
import { hash } from "./hashing.ts";

const SEPARATOR = new Uint8Array([0]);

/** What is hashed or signed: the tag, a zero byte, then the canonical JSON. */
const messageUnder = (tag: DomainTag, value: unknown): Uint8Array =>
  concatBytes(
    new TextEncoder().encode(DOMAIN_TAGS[tag]),
    SEPARATOR,
    canonicalBytes(value),
  );

const sign = (tag: DomainTag, value: unknown, privateKey: PrivateKey): string =>
  toBase64Url(
    ed25519.sign(messageUnder(tag, value), fromBase64Url(privateKey)),
  );

/** Strict RFC 8032 checking. A key or signature that is not on the curve does not verify. */
const verifies = (
  tag: DomainTag,
  value: unknown,
  signature: string,
  publicKey: PublicKey,
): boolean => {
  const [, valid] = attempt(() =>
    ed25519.verify(
      fromBase64Url(signature),
      messageUnder(tag, value),
      fromBase64Url(publicKey),
      { zip215: false },
    ),
  );
  return valid === true;
};

export const hashStatement = (statement: Statement) =>
  hash(messageUnder("attestation", statement));

export const signAttestation = (
  statement: Statement,
  privateKey: PrivateKey,
): Attestation => Attestation.parse(sign("attestation", statement, privateKey));

export const verifyAttestation = (
  statement: Statement,
  attestation: Attestation,
  signerKey: PublicKey,
): boolean => verifies("attestation", statement, attestation, signerKey);

export const countersign = (
  message: CountersignMessage,
  privateKey: PrivateKey,
): Countersignature =>
  Countersignature.parse(sign("countersign", message, privateKey));

export const verifyCountersignature = (
  message: CountersignMessage,
  countersignature: Countersignature,
  vaultKey: PublicKey,
): boolean => verifies("countersign", message, countersignature, vaultKey);

export const signDigitalSeal = (
  message: DigitalSealMessage,
  privateKey: PrivateKey,
): DigitalSealSignature =>
  DigitalSealSignature.parse(sign("digital-seal", message, privateKey));

/** Whether the seal's signature verifies over `message`, the one the vault holds for the Issuance the seal names. */
export const verifyDigitalSeal = (
  message: DigitalSealMessage,
  { issuanceId, signature }: DigitalSeal,
  vaultKey: PublicKey,
): boolean =>
  issuanceId === message.issuanceId &&
  verifies("digital-seal", message, signature, vaultKey);

export const signRequest = (
  message: RequestMessage,
  privateKey: PrivateKey,
): RequestSignature =>
  RequestSignature.parse(sign("request", message, privateKey));

export const verifyRequest = (
  message: RequestMessage,
  signature: RequestSignature,
  agentKey: PublicKey,
): boolean => verifies("request", message, signature, agentKey);

export const hashEntry = (content: unknown) =>
  hash(messageUnder("audit", content));
