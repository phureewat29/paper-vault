import { resolve } from "node:path";
import { z } from "zod";

import type { Result } from "@paper-vault/core/result";
import type { AgentClient } from "@paper-vault/sdk";
import type {
  CertifyRequest,
  IssuanceId,
  SourceDocumentKind,
} from "@paper-vault/validators";
import {
  andThenAsync,
  err,
  genAsync,
  map,
  match,
  ok,
  unwrap,
} from "@paper-vault/core/result";
import { createAgentClient } from "@paper-vault/sdk";

import type { AgentKeyFailure } from "./key.ts";
import { newFileAt, readBytes, readEach, saved } from "../files.ts";
import { verificationInstructionsFor } from "../verification-instructions.ts";
import { readAgentKey } from "./key.ts";

export type AgentSetup = {
  readonly url: string;
  readonly agentKeyPath: string;
};

const Placed = z.object({ file: z.number().int().nonnegative() });

/** The vault names a refused file by its place in the deposit; the Agent knows it by path. */
const withPath = <Failure extends { readonly kind: string }>(
  failure: Failure,
  paths: readonly string[],
): Failure | (Failure & { readonly path: string }) => {
  const file = Placed.safeParse(failure).data?.file;
  const path = file === undefined ? undefined : paths.at(file);
  return path === undefined ? failure : { ...failure, path: resolve(path) };
};

// Files go by path, so a file's contents never pass through a model's context.
const agentOperations = (client: AgentClient, setup: AgentSetup) => ({
  whoami: async () =>
    map(await client.whoami(), (me) => ({
      ...me,
      vault: { ...me.vault, url: setup.url },
      agentKeyPath: setup.agentKeyPath,
    })),
  listSourceDocuments: client.listSourceDocuments,
  listHandwrittenSignatures: client.listHandwrittenSignatures,
  listIssuances: client.listIssuances,
  revoke: client.revoke,
  /**
   * Lists before it deposits, so a failure there changes nothing. The vault
   * names the duplicates: the Agent cannot hash its own files to tell (C10).
   */
  depositFiles: ({
    paths,
    ...described
  }: {
    readonly kind: SourceDocumentKind;
    readonly label: string;
    readonly paths: readonly string[];
  }) =>
    genAsync(async function* () {
      const contents = yield* unwrap(readEach(paths));
      const deposited = yield* unwrap(await client.listSourceDocuments());
      const sourceDocument = yield* unwrap(
        match(await client.deposit({ ...described, contents }), {
          ok,
          err: (failure) => err(withPath(failure, paths)),
        }),
      );
      const duplicateOf = deposited
        .filter(
          ({ kind, contentHash }) =>
            kind === sourceDocument.kind &&
            contentHash === sourceDocument.contentHash,
        )
        .map(({ id }) => id);
      return { sourceDocument, duplicateOf };
    }),
  /** The path is checked before the vault issues anything, so no copy is issued that cannot be saved (F9). */
  certifyTo: (request: CertifyRequest, outputPath: string | undefined) =>
    genAsync(async function* () {
      const path =
        outputPath === undefined
          ? undefined
          : yield* unwrap(newFileAt(outputPath));
      const { issuance, outboxPath, content } = yield* unwrap(
        await client.certify(request),
      );
      const savedTo =
        path === undefined
          ? undefined
          : yield* unwrap(
              saved(content, path, { issuanceId: issuance.id, outboxPath }),
            );
      return {
        issuance,
        outboxPath,
        savedTo,
        verificationInstructions: verificationInstructionsFor(
          issuance.statement.vaultKeyId,
        ),
      };
    }),
  downloadTo: (issuanceId: IssuanceId, outputPath: string) =>
    genAsync(async function* () {
      const path = yield* unwrap(newFileAt(outputPath));
      const { outboxPath, content } = yield* unwrap(
        await client.exportIssuedPdf(issuanceId),
      );
      const savedTo = yield* unwrap(
        saved(content, path, { issuanceId, outboxPath }),
      );
      return { outboxPath, savedTo };
    }),
  verifyFile: (path: string) => andThenAsync(readBytes(path), client.verify),
});

export type AgentOperations = ReturnType<typeof agentOperations>;

/**
 * The Agent's operations, signing with the key file at `agentKeyPath`.
 * A relative path starts at the working directory.
 */
export const connectAgent = ({
  url,
  agentKeyPath,
}: AgentSetup): Result<AgentOperations, AgentKeyFailure> => {
  const absolute = resolve(agentKeyPath);
  return map(readAgentKey(absolute), (privateKey) =>
    agentOperations(createAgentClient({ url, privateKey }), {
      url,
      agentKeyPath: absolute,
    }),
  );
};
