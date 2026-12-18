import { bytesToHex, concatBytes, hexToBytes } from "@noble/hashes/utils.js";
import { attempt } from "es-toolkit";

import type {
  DigitalSealMessage,
  Instant,
  PrivateKey,
} from "@paper-vault/validators";
import {
  DigitalSeal,
  instantOf,
  SourceDocumentKind,
} from "@paper-vault/validators";

import { fromBase64Url, toBase64Url } from "./encoding.ts";
import { publicKeyOf } from "./keys.ts";
import { signDigitalSeal } from "./tagged.ts";

/**
 * A Digital seal as the bytes of a QR code. It carries everything a
 * Verifier needs, so anyone can check it without the vault:
 *
 *   0–1     `PV`
 *   2–33    the vault's public key
 *   34–49   the issuance id, the 16 bytes after `iss_`
 *   50–55   the issue time, in milliseconds since 1970, big-endian
 *   56–61   the expiry time the same way, or zeros for none
 *   62      the kind, by its place in SourceDocumentKind
 *   63–     the principal's name, the purpose and the recipient, each as
 *           its length in two bytes and its UTF-8, length 0 for no recipient
 *   last 64 the vault's signature over the message under `digital-seal`
 */
const HEADER = Uint8Array.of(0x50, 0x56);
const AT = { key: 2, id: 34, issuedAt: 50, expiresAt: 56, kind: 62 } as const;
const TEXTS_AT = 63;
const KINDS = SourceDocumentKind.options;

const timeBytes = (instant: Instant | undefined): Uint8Array => {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(
    0,
    BigInt(instant === undefined ? 0 : Date.parse(instant)),
  );
  return bytes.subarray(2);
};

const textBytes = (text: string | undefined): Uint8Array => {
  const utf8 = new TextEncoder().encode(text ?? "");
  const length = new Uint8Array(2);
  new DataView(length.buffer).setUint16(0, utf8.length);
  return concatBytes(length, utf8);
};

export const digitalSealOf = (
  message: DigitalSealMessage,
  vaultPrivateKey: PrivateKey,
): Uint8Array =>
  concatBytes(
    HEADER,
    fromBase64Url(publicKeyOf(vaultPrivateKey)),
    hexToBytes(message.issuanceId.slice("iss_".length)),
    timeBytes(message.issuedAt),
    timeBytes(message.expiresAt),
    Uint8Array.of(KINDS.indexOf(message.kind)),
    textBytes(message.principalName),
    textBytes(message.purpose),
    textBytes(message.recipient),
    fromBase64Url(signDigitalSeal(message, vaultPrivateKey)),
  );

/** The three texts, each read at the end of the one before. */
const textsFrom = (view: DataView, bytes: Uint8Array) =>
  [0, 1, 2].reduce<{
    readonly texts: readonly Uint8Array[];
    readonly end: number;
  }>(
    ({ texts, end }) => {
      const length = view.getUint16(end);
      const start = end + 2;
      return {
        texts: [...texts, bytes.subarray(start, start + length)],
        end: start + length,
      };
    },
    { texts: [], end: TEXTS_AT },
  );

const utf8 = new TextDecoder("utf-8", { fatal: true });

const fieldsOf = (bytes: Uint8Array): unknown => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const time = (at: number) =>
    view.getUint16(at) * 2 ** 32 + view.getUint32(at + 2);
  const expires = time(AT.expiresAt);
  const {
    texts: [principalName, purpose, recipient = new Uint8Array()],
    end,
  } = textsFrom(view, bytes);
  return {
    message: {
      issuanceId: `iss_${bytesToHex(bytes.subarray(AT.id, AT.issuedAt))}`,
      principalName: utf8.decode(principalName),
      kind: KINDS[view.getUint8(AT.kind)],
      purpose: utf8.decode(purpose),
      ...(recipient.length === 0 ? {} : { recipient: utf8.decode(recipient) }),
      issuedAt: instantOf(time(AT.issuedAt)),
      ...(expires === 0 ? {} : { expiresAt: instantOf(expires) }),
    },
    vaultKey: toBase64Url(bytes.subarray(AT.key, AT.id)),
    signature: toBase64Url(bytes.subarray(end)),
  };
};

/** The Digital seal a QR code's bytes hold, or undefined when they hold none. It does not check the signature. */
export const readDigitalSeal = (bytes: Uint8Array): DigitalSeal | undefined => {
  const [, seal] = attempt(() => DigitalSeal.parse(fieldsOf(bytes)));
  return HEADER.every((byte, at) => bytes[at] === byte)
    ? (seal ?? undefined)
    : undefined;
};
