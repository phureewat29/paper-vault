import { concatBytes } from "@noble/hashes/utils.js";
import { attempt } from "es-toolkit";
import { z } from "zod";

import type {
  DigitalSealMessage,
  Instant,
  PrivateKey,
  PublicKey,
} from "@paper-vault/validators";
import {
  instantOf,
  IssuanceId,
  PrincipalName,
  Purpose,
  Recipient,
  SourceDocumentKind,
} from "@paper-vault/validators";

import { canonicalBytes } from "./canonical-json.ts";
import { fromBase64Url, toBase64Url } from "./encoding.ts";
import { pointOf, publicKeyAt, publicKeyOf, sign, verifies } from "./keys.ts";

const Coordinate = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const Header = z.strictObject({
  alg: z.literal("ES256"),
  jwk: z.strictObject({
    crv: z.literal("P-256"),
    kty: z.literal("EC"),
    x: Coordinate,
    y: Coordinate,
  }),
});

/** The seal's words under the names JWT registers, where it has one (RFC 7519, and OpenID Connect's `name`). */
const Claims = z.strictObject({
  jti: IssuanceId,
  name: PrincipalName,
  kind: SourceDocumentKind,
  purpose: Purpose,
  recipient: Recipient.optional(),
  iat: z.number(),
  exp: z.number().optional(),
});

const secondsOf = (instant: Instant): number => Date.parse(instant) / 1000;

/** JWT allows a fraction of a second, which keeps the milliseconds. */
const instantAt = (seconds: number): Instant =>
  instantOf(Math.round(seconds * 1000));

const headerOf = (vaultKey: PublicKey): z.input<typeof Header> => {
  const point = pointOf(vaultKey);
  return {
    alg: "ES256",
    jwk: {
      crv: "P-256",
      kty: "EC",
      x: toBase64Url(point.subarray(1, 33)),
      y: toBase64Url(point.subarray(33)),
    },
  };
};

const claimsOf = (message: DigitalSealMessage): z.input<typeof Claims> => ({
  jti: message.issuanceId,
  name: message.principalName,
  kind: message.kind,
  purpose: message.purpose,
  recipient: message.recipient,
  iat: secondsOf(message.issuedAt),
  exp: message.expiresAt && secondsOf(message.expiresAt),
});

const messageOf = (claims: z.output<typeof Claims>): DigitalSealMessage => ({
  issuanceId: claims.jti,
  principalName: claims.name,
  kind: claims.kind,
  purpose: claims.purpose,
  ...(claims.recipient === undefined ? {} : { recipient: claims.recipient }),
  issuedAt: instantAt(claims.iat),
  ...(claims.exp === undefined ? {} : { expiresAt: instantAt(claims.exp) }),
});

const utf8 = new TextEncoder();

/**
 * A Digital seal: a JWT signed with ES256, whose header carries the vault's
 * public key, so any JWT library checks it with nothing from the vault.
 */
export const digitalSealOf = (
  message: DigitalSealMessage,
  vaultPrivateKey: PrivateKey,
): string => {
  const signed = [headerOf(publicKeyOf(vaultPrivateKey)), claimsOf(message)]
    .map((part) => toBase64Url(canonicalBytes(part)))
    .join(".");
  return `${signed}.${toBase64Url(sign(utf8.encode(signed), vaultPrivateKey, "compact"))}`;
};

const jsonIn = (part: string): unknown =>
  JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(fromBase64Url(part)),
  );

const COMPACT = /^([\w-]+)\.([\w-]+)\.([\w-]{86})$/;

type ReadSeal = {
  readonly message: DigitalSealMessage;
  /** The key the seal carries, which `verifies` was worked out under. */
  readonly vaultKey: PublicKey;
  readonly verifies: boolean;
};

const read = (text: string): ReadSeal => {
  const [, header = "", claims = "", signature = ""] = COMPACT.exec(text) ?? [];
  const { jwk } = Header.parse(jsonIn(header));
  const vaultKey = publicKeyAt(
    concatBytes(Uint8Array.of(4), fromBase64Url(jwk.x), fromBase64Url(jwk.y)),
  );
  return {
    message: messageOf(Claims.parse(jsonIn(claims))),
    vaultKey,
    verifies: verifies(
      fromBase64Url(signature),
      utf8.encode(`${header}.${claims}`),
      vaultKey,
      "compact",
    ),
  };
};

/** The Digital seal a QR code's text is, or undefined when it is none. */
export const readDigitalSeal = (text: string): ReadSeal | undefined =>
  attempt(() => read(text))[1] ?? undefined;
