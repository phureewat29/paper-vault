import { ed25519 } from "@noble/curves/ed25519.js";
import { randomBytes } from "@noble/hashes/utils.js";

import {
  AgentId,
  HandwrittenSignatureId,
  IssuanceId,
  KeyId,
  Nonce,
  PrincipalId,
  PrivateKey,
  PublicKey,
  SourceDocumentId,
} from "@paper-vault/validators";

import { fromBase64Url, toBase64Url } from "./encoding.ts";
import { hash } from "./hashing.ts";

export type KeyPair = {
  readonly publicKey: PublicKey;
  readonly privateKey: PrivateKey;
};

export const publicKeyOf = (privateKey: PrivateKey): PublicKey =>
  PublicKey.parse(toBase64Url(ed25519.getPublicKey(fromBase64Url(privateKey))));

export const generateKeyPair = (): KeyPair => {
  const privateKey = PrivateKey.parse(
    toBase64Url(ed25519.utils.randomSecretKey()),
  );
  return { privateKey, publicKey: publicKeyOf(privateKey) };
};

export const keyIdOf = (publicKey: PublicKey): KeyId =>
  KeyId.parse(hash(fromBase64Url(publicKey)));

const randomHex = (): string => Buffer.from(randomBytes(16)).toString("hex");

export const mintNonce = (): Nonce => Nonce.parse(randomHex());
export const mintIssuanceId = (): IssuanceId =>
  IssuanceId.parse(`iss_${randomHex()}`);
export const mintPrincipalId = (): PrincipalId =>
  PrincipalId.parse(`prn_${randomHex()}`);
export const mintSourceDocumentId = (): SourceDocumentId =>
  SourceDocumentId.parse(`src_${randomHex()}`);
export const mintHandwrittenSignatureId = (): HandwrittenSignatureId =>
  HandwrittenSignatureId.parse(`hws_${randomHex()}`);
export const mintAgentId = (): AgentId => AgentId.parse(`agt_${randomHex()}`);
