import { p256 } from "@noble/curves/nist.js";
import { concatBytes, hexToBytes, randomBytes } from "@noble/hashes/utils.js";
import { attempt } from "es-toolkit";

import {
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

type KeyPair = {
  readonly publicKey: PublicKey;
  readonly privateKey: PrivateKey;
};

export const publicKeyOf = (privateKey: PrivateKey): PublicKey =>
  PublicKey.parse(toBase64Url(p256.getPublicKey(fromBase64Url(privateKey))));

export const generateKeyPair = (): KeyPair => {
  const privateKey = PrivateKey.parse(
    toBase64Url(p256.utils.randomSecretKey()),
  );
  return { privateKey, publicKey: publicKeyOf(privateKey) };
};

/** A public key as X.509 and JWK give it: 0x04, then both coordinates. */
export const pointOf = (publicKey: PublicKey): Uint8Array =>
  p256.Point.fromBytes(fromBase64Url(publicKey)).toBytes(false);

/** Throws when the bytes are no point on the curve. */
export const publicKeyAt = (point: Uint8Array): PublicKey =>
  PublicKey.parse(toBase64Url(p256.Point.fromBytes(point).toBytes()));

// SEQUENCE { SEQUENCE { id-ecPublicKey, prime256v1 }, BIT STRING of 65 bytes }, up to those bytes (RFC 5480).
const P256_SPKI = hexToBytes(
  "3059301306072a8648ce3d020106082a8648ce3d030107034200",
);

/** A public key as X.509 writes it, a DER SubjectPublicKeyInfo. */
export const spkiOf = (publicKey: PublicKey): Uint8Array =>
  concatBytes(P256_SPKI, pointOf(publicKey));

/** The SHA-256 of the DER SubjectPublicKeyInfo (RFC 7093, method 4), which any crypto library works out from a certificate or a JWK. */
export const keyIdOf = (publicKey: PublicKey): KeyId =>
  KeyId.parse(hash(spkiOf(publicKey)));

/** Whether a key is a point on the curve, which its length does not show. */
export const isOnCurve = (publicKey: PublicKey): boolean =>
  p256.utils.isValidPublicKey(fromBase64Url(publicKey), true);

/** How ECDSA's r and s are written: one after the other in a JWT and a request, as DER in X.509 and CMS. */
type SignatureFormat = "compact" | "der";

/**
 * ECDSA with P-256 and SHA-256. Its nonce comes from the key and the message
 * (RFC 6979), so the same message always gives the same bytes.
 */
export const sign = (
  message: Uint8Array,
  privateKey: PrivateKey,
  format: SignatureFormat,
): Uint8Array => p256.sign(message, fromBase64Url(privateKey), { format });

/** A key or signature that is not on the curve does not verify. */
export const verifies = (
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: PublicKey,
  format: SignatureFormat,
): boolean => {
  const [, valid] = attempt(() =>
    p256.verify(signature, message, fromBase64Url(publicKey), { format }),
  );
  return valid === true;
};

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
