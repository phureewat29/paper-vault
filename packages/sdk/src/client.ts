import { createTRPCClient, httpLink } from "@trpc/client";
import { attemptAsync } from "es-toolkit";
import { z } from "zod";

import type { AppRouter, RouterInputs } from "@paper-vault/api";
import type { Result } from "@paper-vault/core/result";
import type {
  CertifyRequestInput,
  IssuanceId,
  PrincipalId,
  PrivateKey,
} from "@paper-vault/validators";
import { err, genAsync, map, ok, unwrap } from "@paper-vault/core/result";
import {
  fromBase64,
  hashInput,
  keyIdOf,
  mintNonce,
  publicKeyOf,
  signAttestation,
  signRequest,
  toBase64,
} from "@paper-vault/crypto";
import { instantOf, SIGNED_REQUEST_HEADERS } from "@paper-vault/validators";

import { differences } from "./comparison.ts";

const Rejection = z.looseObject({
  kind: z.string(),
  message: z.string().optional(),
});

/**
 * Why a call did not go through: the vault's rejection with whatever it
 * says about it, or `request_failed`, with the URL, when it never answered.
 */
type Failure = Readonly<z.infer<typeof Rejection>>;

const Rejected = z.object({ data: z.object({ rejection: Rejection }) });
const Thrown = z.object({ message: z.string() });

const failureOf = (error: unknown, url: string): Failure =>
  Rejected.safeParse(error).data?.data.rejection ?? {
    kind: "request_failed",
    url,
    message: Thrown.safeParse(error).data?.message,
  };

const attemptCallTo =
  (url: string) =>
  async <T extends object>(
    call: () => Promise<T>,
  ): Promise<Result<T, Failure>> => {
    const [error, value] = await attemptAsync(call);
    return value === null ? err(failureOf(error, url)) : ok(value);
  };

const delivered = <T extends { readonly contentBase64?: string }>({
  contentBase64,
  ...rest
}: T) => ({
  ...rest,
  content: contentBase64 === undefined ? undefined : fromBase64(contentBase64),
});

/**
 * A typed client for one Agent. The private key stays here: it signs each
 * request and each Attestation, and neither it nor anything made from it
 * but signatures is sent.
 */
export const createAgentClient = (options: {
  readonly url: string;
  readonly privateKey: PrivateKey;
}) => {
  const { url, privateKey } = options;
  const keyId = keyIdOf(publicKeyOf(privateKey));
  const attemptCall = attemptCallTo(url);

  const trpc = createTRPCClient<AppRouter>({
    links: [
      httpLink({
        url,
        headers: ({ op }) => {
          const signed = {
            keyId,
            timestamp: instantOf(Date.now()),
            nonce: mintNonce(),
          };
          const signature = signRequest(
            { ...signed, path: op.path, inputHash: hashInput(op.input) },
            privateKey,
          );
          return {
            [SIGNED_REQUEST_HEADERS.keyId]: signed.keyId,
            [SIGNED_REQUEST_HEADERS.timestamp]: signed.timestamp,
            [SIGNED_REQUEST_HEADERS.nonce]: signed.nonce,
            [SIGNED_REQUEST_HEADERS.signature]: signature,
          };
        },
      }),
    ],
  });

  const whoami = () => attemptCall(() => trpc.access.whoami.query());

  return {
    whoami,
    listSourceDocuments: (principalId: PrincipalId) =>
      attemptCall(() => trpc.custody.sourceDocuments.query({ principalId })),
    listHandwrittenSignatures: (principalId: PrincipalId) =>
      attemptCall(() =>
        trpc.custody.handwrittenSignatures.query({ principalId }),
      ),
    /** `contents` holds one image per Side, in the kind's order, or one scan. */
    deposit: ({
      contents,
      ...described
    }: Omit<RouterInputs["custody"]["deposit"], "contentsBase64"> & {
      readonly contents: readonly Uint8Array[];
    }) =>
      attemptCall(() =>
        trpc.custody.deposit.mutate({
          ...described,
          contentsBase64: contents.map(toBase64),
        }),
      ),
    /**
     * The whole signing ceremony: prepare, compare the Statement with the
     * request, sign the Attestation, finalize. It stops before signing when
     * the Statement differs in any field.
     */
    certify: (request: CertifyRequestInput) =>
      genAsync(async function* () {
        const me = yield* unwrap(await whoami());
        const statement = yield* unwrap(
          await attemptCall(() => trpc.issuance.prepare.mutate(request)),
        );
        const fields = differences(request, statement, {
          signerKeyId: keyId,
          vaultKeyId: me.vault.keyId,
        });
        yield* unwrap(
          fields.length === 0
            ? ok(undefined)
            : err({ kind: "statement_mismatch", fields }),
        );
        const finalized = yield* unwrap(
          await attemptCall(() =>
            trpc.issuance.finalize.mutate({
              issuanceId: statement.issuanceId,
              attestation: signAttestation(statement, privateKey),
            }),
          ),
        );
        return delivered(finalized);
      }),
    listIssuances: (principalId: PrincipalId) =>
      attemptCall(() => trpc.issuance.list.query({ principalId })),
    readIssuance: (issuanceId: IssuanceId) =>
      attemptCall(() => trpc.issuance.read.query({ issuanceId })),
    revoke: (input: RouterInputs["issuance"]["revoke"]) =>
      attemptCall(() => trpc.issuance.revoke.mutate(input)),
    exportIssuedPdf: async (issuanceId: IssuanceId) =>
      map(
        await attemptCall(() => trpc.issuance.export.query({ issuanceId })),
        delivered,
      ),
    verify: (file: Uint8Array) =>
      attemptCall(() =>
        trpc.verification.verify.mutate({ contentBase64: toBase64(file) }),
      ),
  };
};

export type AgentClient = ReturnType<typeof createAgentClient>;
