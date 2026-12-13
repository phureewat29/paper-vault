import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

import { Hash } from "@paper-vault/validators";

import { canonicalBytes } from "./canonical-json.ts";

export const hash = (bytes: Uint8Array): Hash =>
  Hash.parse(bytesToHex(sha256(bytes)));

/** The hash of a call's input, as a signed request names it. */
export const hashInput = (input: unknown): Hash =>
  hash(canonicalBytes(input ?? null));
