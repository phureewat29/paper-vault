import { sha256 } from "@noble/hashes/sha2.js";
import { attempt } from "es-toolkit";

import type { PrivateKey, PublicKey } from "@paper-vault/validators";

import type { OidName } from "./der.ts";
import {
  certifiedKeyOf,
  ECDSA,
  issuerAndSerialNumberOf,
} from "./certificate.ts";
import {
  contentsOf,
  context,
  integer,
  memberOf,
  octets,
  oid,
  sequence,
  set,
} from "./der.ts";
import { equalBytes } from "./encoding.ts";
import { sign, verifies } from "./keys.ts";

const SHA256 = sequence(oid("sha256"));
const VERSION_1 = integer(Uint8Array.of(1));

const attribute = (name: OidName, value: Uint8Array): Uint8Array =>
  sequence(oid(name), set(value));

/**
 * What the vault signs: the hash of the file and that of its certificate, as
 * the attributes PAdES asks for. DER sorts a set, and these stand sorted.
 */
const signedAttributes = (
  fileHash: Uint8Array,
  certificate: Uint8Array,
): readonly Uint8Array[] => [
  attribute("id-contentType", oid("id-data")),
  attribute("id-messageDigest", octets(fileHash)),
  attribute(
    "id-aa-signingCertificateV2",
    sequence(sequence(sequence(octets(sha256(certificate))))),
  ),
];

const signedDataOf = (
  fileHash: Uint8Array,
  certificate: Uint8Array,
  signature: Uint8Array,
): Uint8Array =>
  sequence(
    oid("id-signedData"),
    context(0)(
      sequence(
        VERSION_1,
        set(SHA256),
        sequence(oid("id-data")),
        context(0)(certificate),
        set(
          sequence(
            VERSION_1,
            issuerAndSerialNumberOf(certificate),
            SHA256,
            context(0)(...signedAttributes(fileHash, certificate)),
            ECDSA,
            octets(signature),
          ),
        ),
      ),
    ),
  );

/** The PDF signature over a file's signed bytes: a CMS SignedData (RFC 5652) as PAdES baseline B-B has it (ETSI EN 319 142-1). */
export const signPdfBytes = (
  signedBytes: Uint8Array,
  vault: {
    readonly privateKey: PrivateKey;
    readonly certificate: Uint8Array;
  },
): Uint8Array => {
  const fileHash = sha256(signedBytes);
  return signedDataOf(
    fileHash,
    vault.certificate,
    sign(
      set(...signedAttributes(fileHash, vault.certificate)),
      vault.privateKey,
      "der",
    ),
  );
};

type ReadPdfSignature = {
  /** The key in the signature's certificate, which `verifies` was worked out under. */
  readonly vaultKey: PublicKey;
  readonly verifies: boolean;
  /** Whether the signed bytes still have the hash that was signed. */
  readonly unmodified: boolean;
};

/**
 * Writes the signature again from the parts it read, so that no byte of it
 * can differ from what the vault wrote. Zeros fill the space a PDF reserves.
 */
const read = (
  contents: Uint8Array,
  signedBytes: Uint8Array,
): ReadPdfSignature => {
  const signedData = memberOf(memberOf(contents, 1), 0);
  const certificate = memberOf(memberOf(signedData, 3), 0);
  const signerInfo = memberOf(memberOf(signedData, 4), 0);
  const messageDigest = memberOf(memberOf(signerInfo, 3), 1);
  const fileHash = contentsOf(memberOf(memberOf(messageDigest, 1), 0));
  const signature = contentsOf(memberOf(signerInfo, 5));
  const vaultKey = certifiedKeyOf(certificate);
  const written = new Uint8Array(contents.length);
  written.set(signedDataOf(fileHash, certificate, signature));
  return {
    vaultKey,
    verifies:
      equalBytes(written, contents) &&
      verifies(
        signature,
        set(...signedAttributes(fileHash, certificate)),
        vaultKey,
        "der",
      ),
    unmodified: equalBytes(sha256(signedBytes), fileHash),
  };
};

/** The PDF signature a file's `/Contents` holds, or undefined when it holds none the vault could have made. */
export const readPdfSignature = (
  contents: Uint8Array,
  signedBytes: Uint8Array,
): ReadPdfSignature | undefined =>
  attempt(() => read(contents, signedBytes))[1] ?? undefined;
