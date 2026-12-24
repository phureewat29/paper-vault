import { z } from "zod";

const HEX_64 = /^[0-9a-f]{64}$/;
// base64url without padding: 32 bytes are 43 characters, 33 bytes 44 and 64 bytes 86.
const BASE64URL_32 = /^[A-Za-z0-9_-]{43}$/;
const BASE64URL_33 = /^[A-Za-z0-9_-]{44}$/;
const BASE64URL_64 = /^[A-Za-z0-9_-]{86}$/;

export const Hash = z.string().regex(HEX_64).brand<"Hash">();
export type Hash = z.infer<typeof Hash>;

export const KeyId = z.string().regex(HEX_64).brand<"KeyId">();
export type KeyId = z.infer<typeof KeyId>;

/** A P-256 public key as its compressed point (SEC 1). */
export const PublicKey = z
  .string()
  .regex(BASE64URL_33, { abort: true })
  .brand<"PublicKey">();
export type PublicKey = z.infer<typeof PublicKey>;

export const PrivateKey = z.string().regex(BASE64URL_32).brand<"PrivateKey">();
export type PrivateKey = z.infer<typeof PrivateKey>;

export const Attestation = z
  .string()
  .regex(BASE64URL_64)
  .brand<"Attestation">();
export type Attestation = z.infer<typeof Attestation>;

export const RequestSignature = z
  .string()
  .regex(BASE64URL_64)
  .brand<"RequestSignature">();
export type RequestSignature = z.infer<typeof RequestSignature>;

/** Date.parse rolls 30 February over into March, so the text must come back unchanged. */
const isOnTheCalendar = (text: string): boolean => {
  const epochMs = Date.parse(text);
  return !Number.isNaN(epochMs) && new Date(epochMs).toISOString() === text;
};

/** ISO 8601 in UTC with milliseconds, so two instants compare as strings. */
export const Instant = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  .refine(isOnTheCalendar, "Not a date and time on the calendar")
  .brand<"Instant">();
export type Instant = z.infer<typeof Instant>;

export const instantOf = (epochMs: number): Instant =>
  Instant.parse(new Date(epochMs).toISOString());

export const Nonce = z
  .string()
  .regex(/^[0-9a-f]{32}$/)
  .brand<"Nonce">();
export type Nonce = z.infer<typeof Nonce>;

/**
 * One line of text as it will be signed: no line break, no space at either
 * end. A schema that trimmed instead would change what a signature covers.
 * A control character or half a surrogate pair prints as nothing, and JSON
 * writes it six bytes long, which the Digital seal's QR code has no room for.
 */
export const textLine = (maxLength: number) =>
  z
    .string()
    .max(maxLength)
    .regex(/^\S(?:[^\n\r]*\S)?$/u, {
      error:
        "Must be one line of text, with no line break and no space at either end",
      abort: true,
    })
    .refine(
      (text) => !/[\p{Cc}\p{Cs}]/u.test(text),
      "Must hold no control character",
    );

/** What the first Entry of a Ledger names as the hash before it. */
export const ZERO_HASH = Hash.parse("0".repeat(64));
