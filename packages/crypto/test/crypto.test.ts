import assert from "node:assert/strict";
import { test } from "node:test";

import { Instant, IssuanceId, Nonce } from "@paper-vault/validators";

import {
  canonicalJson,
  fromBase64Url,
  generateKeyPair,
  generateMasterKey,
  hash,
  hashInput,
  keyIdOf,
  open,
  seal,
  signRequest,
  verifyRequest,
} from "../src/index.ts";

test("canonicalJson writes the RFC 8785 sample", () => {
  const sample = {
    numbers: [333333333.3333333, 1e30, 4.5, 2e-3, 1e-27],
    string: '€$\u000f\nA\'B"\\\\"/',
    literals: [null, true, false],
  };
  assert.equal(
    canonicalJson(sample),
    '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$\\u000f\\nA\'B\\"\\\\\\\\\\"/"}',
  );
});

test("canonicalJson sorts members by UTF-16 code units and drops undefined", () => {
  assert.equal(
    canonicalJson({ "€": 1, "\r": 2, "😀": 3, a: undefined, "1": 4 }),
    '{"\\r":2,"1":4,"€":1,"😀":3}',
  );
  assert.throws(() => canonicalJson({ n: Number.NaN }), TypeError);
});

test("hash is SHA-256 in lower-case hex", () => {
  assert.equal(
    hash(new TextEncoder().encode("abc")),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  assert.equal(hashInput(undefined), hashInput(null));
});

test("a signature verifies only under its key, its message and its tag", () => {
  const agent = generateKeyPair();
  const other = generateKeyPair();
  const message = {
    keyId: keyIdOf(agent.publicKey),
    path: "issuance.prepare",
    inputHash: hashInput({ purpose: "bank" }),
    timestamp: Instant.parse("2026-12-16T03:00:00.000Z"),
    nonce: Nonce.parse("00112233445566778899aabbccddeeff"),
  };
  const signature = signRequest(message, agent.privateKey);

  assert.equal(fromBase64Url(signature).length, 64);
  assert.equal(verifyRequest(message, signature, agent.publicKey), true);
  assert.equal(verifyRequest(message, signature, other.publicKey), false);
  assert.equal(
    verifyRequest(
      { ...message, path: "issuance.revoke" },
      signature,
      agent.publicKey,
    ),
    false,
  );
});

test("a sealed item opens only under its own binding and key", () => {
  const masterKey = generateMasterKey();
  const binding = {
    id: IssuanceId.parse(`iss_${"0".repeat(32)}`),
    kind: "passport",
  };
  const plaintext = new TextEncoder().encode(
    "the contents of a source document",
  );
  const sealed = seal(masterKey, binding, plaintext);

  assert.deepEqual(open(masterKey, binding, sealed), plaintext);
  assert.equal(
    open(masterKey, { ...binding, kind: "other" }, sealed),
    undefined,
  );
  assert.equal(open(generateMasterKey(), binding, sealed), undefined);
  assert.equal(
    open(
      masterKey,
      binding,
      sealed.map((byte, at) => (at === 40 ? byte ^ 1 : byte)),
    ),
    undefined,
  );
  assert.notDeepEqual(seal(masterKey, binding, plaintext), sealed);
});
