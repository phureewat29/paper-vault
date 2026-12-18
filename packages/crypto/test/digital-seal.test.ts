import assert from "node:assert/strict";
import { test } from "node:test";

import type { DigitalSealMessage } from "@paper-vault/validators";
import { DigitalSealMessage as Message } from "@paper-vault/validators";

import {
  digitalSealOf,
  generateKeyPair,
  publicKeyOf,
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

test("a Digital seal carries the message and the vault's public key, so it reads back whole", () => {
  const seal = read(digitalSealOf(MESSAGE, vault.privateKey));
  assert.deepEqual(seal.message, MESSAGE);
  assert.equal(seal.vaultKey, publicKeyOf(vault.privateKey));
});

test("it reads back without a recipient or an expiry", () => {
  const { recipient: _recipient, expiresAt: _expiresAt, ...bare } = MESSAGE;
  assert.deepEqual(read(digitalSealOf(bare, vault.privateKey)).message, bare);
});

test("its signature verifies under the key it carries, with nothing from the vault", () => {
  assert.equal(
    verifyDigitalSeal(read(digitalSealOf(MESSAGE, vault.privateKey))),
    true,
  );
});

test("it fails once any word, the key or the signature changes", () => {
  const seal = read(digitalSealOf(MESSAGE, vault.privateKey));
  const other = read(digitalSealOf(MESSAGE, generateKeyPair().privateKey));
  [
    { ...seal, message: { ...MESSAGE, recipient: "Kasikornbank" } },
    { ...seal, message: { ...MESSAGE, expiresAt: undefined } },
    { ...seal, vaultKey: other.vaultKey },
    { ...seal, signature: other.signature },
  ].forEach((changed) => assert.equal(verifyDigitalSeal(changed), false));
});

test("a byte changed in the QR code's words fails the signature", () => {
  const bytes = digitalSealOf(MESSAGE, vault.privateKey);
  // The purpose's last byte comes before the recipient's 2-byte length, its text and the 64-byte signature.
  const recipient = new TextEncoder().encode(MESSAGE.recipient).length;
  const purposeByte = bytes.length - 64 - recipient - 2 - 1;
  const changed = read(
    Uint8Array.from(bytes, (byte, at) =>
      at === purposeByte ? byte ^ 1 : byte,
    ),
  );
  assert.equal(verifyDigitalSeal(changed), false);
});

test("bytes that hold no seal read as none", () => {
  const bytes = digitalSealOf(MESSAGE, vault.privateKey);
  [
    new Uint8Array(),
    new TextEncoder().encode("https://example.com"),
    bytes.subarray(0, bytes.length - 1),
    Uint8Array.from([...bytes, 0]),
    Uint8Array.from(bytes, (byte, at) => (at === 0 ? 0x51 : byte)),
    Uint8Array.from(bytes, (byte, at) => (at === 62 ? 200 : byte)),
  ].forEach((other) => assert.equal(readDigitalSeal(other), undefined));
});
