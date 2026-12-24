import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import { test } from "node:test";

import { Instant } from "@paper-vault/validators";

import {
  generateKeyPair,
  keyIdOf,
  readPdfSignature,
  signPdfBytes,
  vaultCertificateOf,
} from "../src/index.ts";

const vaultOf = (principalName = "Phureewat A") => {
  const { privateKey, publicKey } = generateKeyPair();
  return {
    privateKey,
    publicKey,
    certificate: vaultCertificateOf({
      privateKey,
      principalName,
      keyCreatedAt: Instant.parse("2026-12-16T03:00:00.000Z"),
    }),
  };
};

const vault = vaultOf();
const FILE = new TextEncoder().encode("%PDF-1.7 and all that follows");
const CMS = signPdfBytes(FILE, vault);
/** As a PDF holds it, with zeros after it. */
const CONTENTS = new Uint8Array(2048);
CONTENTS.set(CMS);

const flipped = (bytes: Uint8Array, at: number): Uint8Array =>
  bytes.map((byte, index) => (index === at ? byte ^ 1 : byte));

test("the vault's certificate is one any X.509 reader takes, for the vault key and signed with it", () => {
  const certificate = new X509Certificate(vault.certificate);
  assert.equal(certificate.subject, "CN=Phureewat A");
  assert.equal(certificate.verify(certificate.publicKey), true);
  assert.equal(certificate.ca, false);
  assert.equal(certificate.validFrom, "Dec 16 03:00:00 2026 GMT");
  assert.equal(certificate.validTo, "Dec 31 23:59:59 9999 GMT");
});

test("a name longer than a common name may be is cut, and any name fits the space a PDF keeps", () => {
  const long = vaultOf("ก".repeat(100));
  assert.equal(
    new X509Certificate(long.certificate).subject,
    `CN=${"ก".repeat(64)}`,
  );
  assert.ok(signPdfBytes(FILE, long).length <= 2048);
});

test("a PDF signature names the vault key and verifies, over the bytes it signed", () => {
  assert.deepEqual(readPdfSignature(CONTENTS, FILE), {
    vaultKey: vault.publicKey,
    verifies: true,
    unmodified: true,
  });
});

test("the same bytes always get the same signature", () => {
  assert.deepEqual(signPdfBytes(FILE, vault), CMS);
});

test("a changed file leaves the signature valid, and the file modified", () => {
  assert.deepEqual(readPdfSignature(CONTENTS, flipped(FILE, 9)), {
    vaultKey: vault.publicKey,
    verifies: true,
    unmodified: false,
  });
});

test("a change to any byte of the signature or of the zeros after it is refused", () => {
  Array.from({ length: CONTENTS.length }, (_, at) => at).forEach((at) => {
    const read = readPdfSignature(flipped(CONTENTS, at), FILE);
    assert.notEqual(read?.verifies, true, `byte ${at}`);
  });
});

test("a signature by another vault names that vault's key", () => {
  const forger = vaultOf();
  const read = readPdfSignature(signPdfBytes(FILE, forger), FILE);
  assert.equal(read?.verifies, true);
  assert.notEqual(keyIdOf(read.vaultKey), keyIdOf(vault.publicKey));
});

test("bytes that hold no signature read as none", () => {
  [new Uint8Array(), new Uint8Array(2048), FILE, CMS.subarray(0, 700)].forEach(
    (other) => assert.equal(readPdfSignature(other, FILE), undefined),
  );
});
