import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";
import { test } from "node:test";
import { z } from "zod";

import { DigitalSealMessage } from "@paper-vault/validators";

import {
  digitalSealOf,
  generateKeyPair,
  keyIdOf,
  readDigitalSeal,
  toBase64Url,
} from "../src/index.ts";

const MESSAGE = DigitalSealMessage.parse({
  issuanceId: `iss_${"ab".repeat(16)}`,
  principalName: "Phureewat A",
  kind: "national_id",
  purpose: "เปิดบัญชีเงินฝากออมทรัพย์",
  recipient: "ธนาคารกรุงศรีอยุธยา",
  issuedAt: "2026-12-17T10:04:27.046Z",
  expiresAt: "2027-01-31T16:59:00.000Z",
});

const vault = generateKeyPair();
const SEAL = digitalSealOf(MESSAGE, vault.privateKey);
const [HEADER = "", CLAIMS = "", SIGNATURE = ""] = SEAL.split(".");

const jsonOf = (part: string): unknown =>
  JSON.parse(Buffer.from(part, "base64url").toString());
const partOf = (value: unknown): string =>
  toBase64Url(new TextEncoder().encode(JSON.stringify(value)));

test("a Digital seal carries the message and the vault's public key, so it reads back whole", () => {
  assert.deepEqual(readDigitalSeal(SEAL), {
    message: MESSAGE,
    vaultKey: vault.publicKey,
    verifies: true,
  });
});

test("it reads back without a recipient or an expiry", () => {
  const { recipient: _recipient, expiresAt: _expiresAt, ...bare } = MESSAGE;
  assert.deepEqual(
    readDigitalSeal(digitalSealOf(bare, vault.privateKey))?.message,
    bare,
  );
});

test("it is a JWT whose claims carry their registered names", () => {
  assert.deepEqual(jsonOf(CLAIMS), {
    jti: MESSAGE.issuanceId,
    name: "Phureewat A",
    kind: "national_id",
    purpose: MESSAGE.purpose,
    recipient: MESSAGE.recipient,
    iat: 1797501867.046,
    exp: 1801414740,
  });
});

test("a reader who has only the text and a standard library verifies it and works out the key id", () => {
  const { alg, jwk } = z
    .object({ alg: z.string(), jwk: z.record(z.string(), z.string()) })
    .parse(jsonOf(HEADER));
  const key = createPublicKey({ key: jwk, format: "jwk" });
  assert.equal(alg, "ES256");
  assert.equal(
    verify(
      "sha256",
      Buffer.from(`${HEADER}.${CLAIMS}`),
      { key, dsaEncoding: "ieee-p1363" },
      Buffer.from(SIGNATURE, "base64url"),
    ),
    true,
  );
  assert.equal(
    createHash("sha256")
      .update(key.export({ type: "spki", format: "der" }))
      .digest("hex"),
    keyIdOf(vault.publicKey),
  );
});

test("it fails once a claim, the key or the signature changes", () => {
  const [otherHeader = "", , otherSignature = ""] = digitalSealOf(
    MESSAGE,
    generateKeyPair().privateKey,
  ).split(".");
  const claims = z.record(z.string(), z.unknown()).parse(jsonOf(CLAIMS));
  [
    [HEADER, partOf({ ...claims, recipient: "Kasikornbank" }), SIGNATURE],
    [HEADER, partOf({ ...claims, exp: undefined }), SIGNATURE],
    [otherHeader, CLAIMS, SIGNATURE],
    [HEADER, CLAIMS, otherSignature],
  ].forEach((parts) =>
    assert.equal(readDigitalSeal(parts.join("."))?.verifies, false),
  );
});

test("text that is no seal reads as none", () => {
  const claims = z.record(z.string(), z.unknown()).parse(jsonOf(CLAIMS));
  const header = z.record(z.string(), z.unknown()).parse(jsonOf(HEADER));
  [
    "",
    "https://example.com",
    SEAL.slice(0, -1),
    `${SEAL}A`,
    [partOf({ ...header, alg: "none" }), CLAIMS, SIGNATURE].join("."),
    [partOf({ ...header, alg: "HS256" }), CLAIMS, SIGNATURE].join("."),
    [HEADER, partOf({ ...claims, admin: true }), SIGNATURE].join("."),
    [HEADER, partOf({ ...claims, kind: "diploma" }), SIGNATURE].join("."),
  ].forEach((other) => assert.equal(readDigitalSeal(other), undefined));
});
