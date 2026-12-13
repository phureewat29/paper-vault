import { bytesToHex, concatBytes, hexToBytes } from "@noble/hashes/utils.js";

import type { DigitalSealMessage, PrivateKey } from "@paper-vault/validators";
import { DigitalSeal } from "@paper-vault/validators";

import { fromBase64Url, toBase64Url } from "./encoding.ts";
import { signDigitalSeal } from "./tagged.ts";

/**
 * A Digital seal as the bytes of a QR code, 83 of them, which version 5
 * holds at error correction M:
 *
 *   0–1    `PV`
 *   2      version, 1
 *   3–18   the issuance id, the 16 bytes after `iss_`
 *   19–82  the vault's Ed25519 signature over the message, under
 *          `digital-seal`
 *
 * The message stays in the vault: a verification rebuilds it from the
 * Registry, so the code is the same size whatever the purpose says.
 */
const HEADER = Uint8Array.of(0x50, 0x56, 1);
const ID_BYTES = 16;
const SEAL_BYTES = HEADER.length + ID_BYTES + 64;

export const digitalSealOf = (
  message: DigitalSealMessage,
  vaultPrivateKey: PrivateKey,
): Uint8Array =>
  concatBytes(
    HEADER,
    hexToBytes(message.issuanceId.slice("iss_".length)),
    fromBase64Url(signDigitalSeal(message, vaultPrivateKey)),
  );

/** The Digital seal a QR code's bytes hold, or undefined when they hold none. It does not check the signature. */
export const readDigitalSeal = (bytes: Uint8Array): DigitalSeal | undefined => {
  const parsed = DigitalSeal.safeParse({
    issuanceId: `iss_${bytesToHex(bytes.subarray(HEADER.length, HEADER.length + ID_BYTES))}`,
    signature: toBase64Url(bytes.subarray(HEADER.length + ID_BYTES)),
  });
  return bytes.length === SEAL_BYTES &&
    HEADER.every((byte, at) => bytes[at] === byte) &&
    parsed.success
    ? parsed.data
    : undefined;
};
