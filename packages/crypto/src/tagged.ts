import { ed25519 } from "@noble/curves/ed25519.js";
import { equalBytes } from "@noble/curves/utils.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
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
  DigitalSealMac,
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

// 8 bytes: a forger gets one guess per request to the vault, which alone checks a seal.
const MAC_BYTES = 8;

/**
 * HMAC-SHA256 under a key that HKDF derives from the vault key with the
 * `digital-seal` tag, cut to its first 8 bytes. A MAC, not a signature:
 * only the vault, which holds the key, can make or check one.
 */
const macBytesOf = (
  message: DigitalSealMessage,
  vaultPrivateKey: PrivateKey,
): Uint8Array => {
  const tag = new TextEncoder().encode(DOMAIN_TAGS["digital-seal"]);
  const key = hkdf(sha256, fromBase64Url(vaultPrivateKey), undefined, tag, 32);
  return hmac(sha256, key, messageUnder("digital-seal", message)).subarray(
    0,
    MAC_BYTES,
  );
};

export const digitalSealMacOf = (
  message: DigitalSealMessage,
  vaultPrivateKey: PrivateKey,
): DigitalSealMac =>
  DigitalSealMac.parse(toBase64Url(macBytesOf(message, vaultPrivateKey)));

/** Whether the seal's MAC is the vault's over `message`, the one it holds for the Issuance the seal names. */
export const verifyDigitalSeal = (
  message: DigitalSealMessage,
  { issuanceId, mac }: DigitalSeal,
  vaultPrivateKey: PrivateKey,
): boolean =>
  issuanceId === message.issuanceId &&
  equalBytes(fromBase64Url(mac), macBytesOf(message, vaultPrivateKey));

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
