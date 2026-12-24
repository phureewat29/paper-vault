import { concatBytes, hexToBytes } from "@noble/hashes/utils.js";
import { invariant } from "es-toolkit";

const minimal = (value: number): Uint8Array => {
  const hex = value.toString(16);
  return hexToBytes(hex.padStart(hex.length + (hex.length % 2), "0"));
};

const lengthOf = (size: number): Uint8Array => {
  const bytes = minimal(size);
  return size < 0x80
    ? bytes
    : concatBytes(Uint8Array.of(0x80 | bytes.length), bytes);
};

/** One DER value (X.690) holding `contents`, one after the other. */
const tagged =
  (tag: number) =>
  (...contents: readonly Uint8Array[]): Uint8Array => {
    const value = concatBytes(...contents);
    return concatBytes(Uint8Array.of(tag), lengthOf(value.length), value);
  };

export const sequence = tagged(0x30);
export const set = tagged(0x31);
export const octets = tagged(0x04);
export const boolean = tagged(0x01);
/** `[number]`, explicit or implicit, around a constructed value. */
export const context = (number: number) => tagged(0xa0 | number);

export const utf8String = (text: string): Uint8Array =>
  tagged(0x0c)(new TextEncoder().encode(text));

/** A whole number that is not negative, so a first byte of 0x80 or more takes a zero before it. */
export const integer = (bytes: Uint8Array): Uint8Array =>
  tagged(0x02)(...((bytes[0] ?? 0) < 0x80 ? [] : [Uint8Array.of(0)]), bytes);

export const bits = (bytes: Uint8Array, unused = 0): Uint8Array =>
  tagged(0x03)(Uint8Array.of(unused), bytes);

/** `YYYYMMDDHHmmssZ`, or without the century up to 2049, as RFC 5280 asks. */
export const time = (instant: string): Uint8Array => {
  const digits = `${instant.replace(/\D/g, "").slice(0, 14)}Z`;
  const ascii = new TextEncoder().encode(digits);
  return digits < "2050"
    ? tagged(0x17)(ascii.subarray(2))
    : tagged(0x18)(ascii);
};

/** Object identifiers by the names their standards give them. */
const OIDS = {
  sha256: "608648016503040201",
  "ecdsa-with-SHA256": "2a8648ce3d040302",
  "id-data": "2a864886f70d010701",
  "id-signedData": "2a864886f70d010702",
  "id-contentType": "2a864886f70d010903",
  "id-messageDigest": "2a864886f70d010904",
  "id-aa-signingCertificateV2": "2a864886f70d010910022f",
  "id-at-commonName": "550403",
  "id-ce-subjectKeyIdentifier": "551d0e",
  "id-ce-keyUsage": "551d0f",
  "id-ce-basicConstraints": "551d13",
} as const;

export type OidName = keyof typeof OIDS;

export const oid = (name: OidName): Uint8Array =>
  tagged(0x06)(hexToBytes(OIDS[name]));

type Read = {
  /** The value with its tag and length. */
  readonly whole: Uint8Array;
  readonly contents: Uint8Array;
};

/** The value the bytes start with. Throws when they end before it does. */
const first = (bytes: Uint8Array): Read => {
  const [, size = 0] = bytes;
  const lengthBytes = size < 0x80 ? 0 : size & 0x7f;
  const start = 2 + lengthBytes;
  const length =
    lengthBytes === 0
      ? size
      : bytes.subarray(2, start).reduce((total, byte) => total * 256 + byte, 0);
  const end = start + length;
  invariant(bytes.length >= end, "The DER value is cut short");
  return {
    whole: bytes.subarray(0, end),
    contents: bytes.subarray(start, end),
  };
};

export const contentsOf = (value: Uint8Array): Uint8Array =>
  first(value).contents;

const split = (bytes: Uint8Array): readonly Uint8Array[] => {
  if (bytes.length === 0) return [];
  const { whole } = first(bytes);
  return [whole, ...split(bytes.subarray(whole.length))];
};

/** The values a constructed value holds, each whole. */
const membersOf = (value: Uint8Array): readonly Uint8Array[] =>
  split(contentsOf(value));

/** The member at `index`, which must be there. */
export const memberOf = (value: Uint8Array, index: number): Uint8Array => {
  const member = membersOf(value).at(index);
  invariant(member !== undefined, `The DER value has no member ${index}`);
  return member;
};
