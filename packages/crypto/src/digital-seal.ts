import { bytesToHex, concatBytes, hexToBytes } from "@noble/hashes/utils.js";

import type { DigitalSealMessage, PrivateKey } from "@paper-vault/validators";
import { DigitalSeal } from "@paper-vault/validators";

import { fromBase64Url, toBase64Url } from "./encoding.ts";
import { digitalSealMacOf } from "./tagged.ts";

/**
 * A Digital seal as the bytes of a QR code, 26 of them, which version 2
 * holds at error correction M:
 *
 *   0–1    `PV`
 *   2–17   the issuance id, the 16 bytes after `iss_`
 *   18–25  the vault's MAC over the message
 *
 * The message stays in the vault: a verification rebuilds it from the
 * Registry, so the code is the same size whatever the purpose says.
 */
const HEADER = Uint8Array.of(0x50, 0x56);
const ID_BYTES = 16;
const SEAL_BYTES = HEADER.length + ID_BYTES + 8;

export const digitalSealOf = (
  message: DigitalSealMessage,
  vaultPrivateKey: PrivateKey,
): Uint8Array =>
  concatBytes(
    HEADER,
    hexToBytes(message.issuanceId.slice("iss_".length)),
    fromBase64Url(digitalSealMacOf(message, vaultPrivateKey)),
  );

/** The Digital seal a QR code's bytes hold, or undefined when they hold none. It does not check the MAC. */
export const readDigitalSeal = (bytes: Uint8Array): DigitalSeal | undefined => {
  const parsed = DigitalSeal.safeParse({
    issuanceId: `iss_${bytesToHex(bytes.subarray(HEADER.length, HEADER.length + ID_BYTES))}`,
    mac: toBase64Url(bytes.subarray(HEADER.length + ID_BYTES)),
  });
  return bytes.length === SEAL_BYTES &&
    HEADER.every((byte, at) => bytes[at] === byte) &&
    parsed.success
    ? parsed.data
    : undefined;
};
