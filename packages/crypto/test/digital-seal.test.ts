import assert from "node:assert/strict";
import { test } from "node:test";

import type { DigitalSealMessage } from "@paper-vault/validators";
import { DigitalSealMessage as Message } from "@paper-vault/validators";

import {
  digitalSealOf,
  generateKeyPair,
  readDigitalSeal,
  verifyDigitalSeal,
} from "../src/index.ts";

const MESSAGE: DigitalSealMessage = Message.parse({
  issuanceId: `iss_${"ab".repeat(16)}`,
  principalName: "Phureewat A",
  kind: "national_id",
  purpose: "เปิดบัญชีเงินฝากออมทรัพย์",
  recipient: "ธนาคารกรุงศรีอยุธยา",
  issuedAt: "2026-12-17T10:04:27.046Z",
  expiresAt: "2027-01-31T16:59:00.000Z",
});

const vault = generateKeyPair();

const read = (bytes: Uint8Array) => {
  const seal = readDigitalSeal(bytes);
  assert.ok(seal !== undefined);
  return seal;
};

test("a Digital seal is 83 bytes whatever the message says, and names its Issuance", () => {
  const long = {
    ...MESSAGE,
    purpose: "ก".repeat(200),
    recipient: "ข".repeat(200),
  };
  assert.equal(digitalSealOf(MESSAGE, vault.privateKey).length, 83);
  assert.equal(digitalSealOf(long, vault.privateKey).length, 83);
  assert.equal(
    read(digitalSealOf(MESSAGE, vault.privateKey)).issuanceId,
    MESSAGE.issuanceId,
  );
});

test("its signature verifies over the vault's message, under the vault's key", () => {
  const seal = read(digitalSealOf(MESSAGE, vault.privateKey));
  assert.equal(verifyDigitalSeal(MESSAGE, seal, vault.publicKey), true);
});

test("it fails over any other message, under any other key, or for another Issuance", () => {
  const seal = read(digitalSealOf(MESSAGE, vault.privateKey));
  assert.equal(
    verifyDigitalSeal(
      { ...MESSAGE, recipient: "Kasikornbank" },
      seal,
      vault.publicKey,
    ),
    false,
  );
  assert.equal(
    verifyDigitalSeal(MESSAGE, seal, generateKeyPair().publicKey),
    false,
  );
  const other = Message.parse({
    ...MESSAGE,
    issuanceId: `iss_${"cd".repeat(16)}`,
  });
  assert.equal(
    verifyDigitalSeal(
      other,
      { ...seal, issuanceId: other.issuanceId },
      vault.publicKey,
    ),
    false,
  );
});

test("bytes that hold no seal read as none", () => {
  const bytes = digitalSealOf(MESSAGE, vault.privateKey);
  [
    new Uint8Array(),
    new TextEncoder().encode("https://example.com"),
    bytes.subarray(0, 82),
    Uint8Array.from([...bytes, 0]),
    Uint8Array.from(bytes, (byte, at) => (at === 2 ? 2 : byte)),
    Uint8Array.from(bytes, (byte, at) => (at === 0 ? 0x51 : byte)),
  ].forEach((other) => assert.equal(readDigitalSeal(other), undefined));
});
