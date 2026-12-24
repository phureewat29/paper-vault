import { concatBytes } from "@noble/hashes/utils.js";

import type {
  DomainTag,
  PrivateKey,
  PublicKey,
  RequestMessage,
  Statement,
} from "@paper-vault/validators";
import {
  Attestation,
  DOMAIN_TAGS,
  RequestSignature,
} from "@paper-vault/validators";

import { canonicalBytes } from "./canonical-json.ts";
import { fromBase64Url, toBase64Url } from "./encoding.ts";
import { hash } from "./hashing.ts";
import { sign, verifies } from "./keys.ts";

const SEPARATOR = new Uint8Array([0]);

/** What is hashed or signed: the tag, a zero byte, then the canonical JSON. */
const messageUnder = (tag: DomainTag, value: unknown): Uint8Array =>
  concatBytes(
    new TextEncoder().encode(DOMAIN_TAGS[tag]),
    SEPARATOR,
    canonicalBytes(value),
  );

export const hashStatement = (statement: Statement) =>
  hash(messageUnder("attestation", statement));

export const signAttestation = (
  statement: Statement,
  privateKey: PrivateKey,
): Attestation =>
  Attestation.parse(
    toBase64Url(
      sign(messageUnder("attestation", statement), privateKey, "compact"),
    ),
  );

export const verifyAttestation = (
  statement: Statement,
  attestation: Attestation,
  signerKey: PublicKey,
): boolean =>
  verifies(
    fromBase64Url(attestation),
    messageUnder("attestation", statement),
    signerKey,
    "compact",
  );

export const signRequest = (
  message: RequestMessage,
  privateKey: PrivateKey,
): RequestSignature =>
  RequestSignature.parse(
    toBase64Url(sign(messageUnder("request", message), privateKey, "compact")),
  );

export const verifyRequest = (
  message: RequestMessage,
  signature: RequestSignature,
  agentKey: PublicKey,
): boolean =>
  verifies(
    fromBase64Url(signature),
    messageUnder("request", message),
    agentKey,
    "compact",
  );

export const hashEntry = (content: unknown) =>
  hash(messageUnder("audit", content));
