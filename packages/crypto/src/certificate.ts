import { hexToBytes } from "@noble/hashes/utils.js";
import { invariant } from "es-toolkit";

import type { Instant, PrivateKey, PublicKey } from "@paper-vault/validators";

import type { OidName } from "./der.ts";
import {
  bits,
  boolean,
  contentsOf,
  context,
  integer,
  memberOf,
  octets,
  oid,
  sequence,
  set,
  time,
  utf8String,
} from "./der.ts";
import { equalBytes } from "./encoding.ts";
import { keyIdOf, publicKeyAt, publicKeyOf, sign, spkiOf } from "./keys.ts";

export const ECDSA = sequence(oid("ecdsa-with-SHA256"));

/** RFC 5280 gives a common name no more than this many characters. */
const MAX_COMMON_NAME = 64;

/** RFC 5280's date for a certificate that has no set end. */
const NO_END = "99991231235959";

const VERSION_3 = context(0)(integer(Uint8Array.of(2)));

const extension = (
  name: OidName,
  critical: boolean,
  value: Uint8Array,
): Uint8Array =>
  sequence(
    oid(name),
    ...(critical ? [boolean(Uint8Array.of(0xff))] : []),
    octets(value),
  );

/**
 * The vault's X.509 certificate, which it signs with its own key, for the
 * PDF signature to name its signer by. The same key, name and time always
 * give the same bytes, so a reader who has trusted it once knows it again.
 */
export const vaultCertificateOf = (vault: {
  readonly privateKey: PrivateKey;
  readonly principalName: string;
  readonly keyCreatedAt: Instant;
}): Uint8Array => {
  const publicKey = publicKeyOf(vault.privateKey);
  const keyId = hexToBytes(keyIdOf(publicKey));
  const commonName = [...vault.principalName]
    .slice(0, MAX_COMMON_NAME)
    .join("");
  const name = sequence(
    set(sequence(oid("id-at-commonName"), utf8String(commonName))),
  );
  const tbs = sequence(
    VERSION_3,
    // A serial number holds 20 bytes at most, and is not zero.
    integer(Uint8Array.of(1, ...keyId.subarray(0, 16))),
    ECDSA,
    name,
    sequence(time(vault.keyCreatedAt), time(NO_END)),
    name,
    spkiOf(publicKey),
    context(3)(
      sequence(
        extension("id-ce-basicConstraints", true, sequence()),
        // digitalSignature and contentCommitment, the first two of nine bits.
        extension("id-ce-keyUsage", true, bits(Uint8Array.of(0b11000000), 6)),
        extension("id-ce-subjectKeyIdentifier", false, octets(keyId)),
      ),
    ),
  );
  return sequence(tbs, ECDSA, bits(sign(tbs, vault.privateKey, "der")));
};

const TBS = { serialNumber: 1, issuer: 3, subjectPublicKeyInfo: 6 } as const;

export const issuerAndSerialNumberOf = (certificate: Uint8Array) => {
  const tbs = memberOf(certificate, 0);
  return sequence(memberOf(tbs, TBS.issuer), memberOf(tbs, TBS.serialNumber));
};

/** The P-256 key a certificate is for. Throws when it is for any other. */
export const certifiedKeyOf = (certificate: Uint8Array): PublicKey => {
  const spki = memberOf(memberOf(certificate, 0), TBS.subjectPublicKeyInfo);
  const publicKey = publicKeyAt(contentsOf(memberOf(spki, 1)).subarray(1));
  invariant(
    equalBytes(spkiOf(publicKey), spki),
    "The certificate is for a key that is not P-256",
  );
  return publicKey;
};
