import type { CertifyRequest, KeyId, Statement } from "@paper-vault/validators";

const sameLines = (
  written: readonly string[],
  asked: readonly string[] | undefined,
): boolean =>
  asked === undefined ||
  (written.length === asked.length &&
    written.every((line, index) => line === asked[index]));

/**
 * The fields of a Statement that differ from what the Agent asked for, or
 * that name another signer or another vault than the ones it knows. The
 * Agent signs only when there are none.
 */
export const differences = (
  request: CertifyRequest,
  statement: Statement,
  known: { readonly signerKeyId: KeyId; readonly vaultKeyId: KeyId },
): readonly string[] => {
  const same: Readonly<Record<string, boolean>> = {
    purpose: statement.purpose === request.purpose,
    recipient: statement.recipient === request.recipient,
    expiresAt: statement.expiresAt === request.expiresAt,
    overlayLines: sameLines(statement.overlayLines, request.overlayLines),
    handwrittenSignature:
      (statement.handwrittenSignature?.id ?? "none") ===
      request.handwrittenSignature,
    signerKeyId: statement.signerKeyId === known.signerKeyId,
    vaultKeyId: statement.vaultKeyId === known.vaultKeyId,
  };
  return Object.keys(same).filter((field) => same[field] === false);
};
