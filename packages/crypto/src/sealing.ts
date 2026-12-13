import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, randomBytes } from "@noble/hashes/utils.js";
import { attempt } from "es-toolkit";

import { canonicalBytes } from "./canonical-json.ts";

const KEY_BYTES = 32;
const NONCE_BYTES = 24;
const LABEL = new TextEncoder().encode("paper-vault/seal/v1\0");

export const generateMasterKey = (): Uint8Array => randomBytes(KEY_BYTES);

/**
 * Each item has its own key, derived from the master key and the item's
 * binding. The binding is also the associated data, so a ciphertext put in
 * another item's place does not open.
 */
const cipherFor = (
  masterKey: Uint8Array,
  binding: unknown,
  nonce: Uint8Array,
) => {
  const bound = concatBytes(LABEL, canonicalBytes(binding));
  const key = hkdf(sha256, masterKey, undefined, bound, KEY_BYTES);
  return xchacha20poly1305(key, nonce, bound);
};

export const seal = (
  masterKey: Uint8Array,
  binding: unknown,
  plaintext: Uint8Array,
): Uint8Array => {
  const nonce = randomBytes(NONCE_BYTES);
  return concatBytes(
    nonce,
    cipherFor(masterKey, binding, nonce).encrypt(plaintext),
  );
};

export const open = (
  masterKey: Uint8Array,
  binding: unknown,
  sealed: Uint8Array,
): Uint8Array | undefined => {
  const [, plaintext] = attempt(() =>
    cipherFor(masterKey, binding, sealed.subarray(0, NONCE_BYTES)).decrypt(
      sealed.subarray(NONCE_BYTES),
    ),
  );
  return plaintext ?? undefined;
};
