import type { TRPCRouterRecord } from "@trpc/server";

import {
  deposit,
  listHandwrittenSignatures,
  listSourceDocuments,
} from "@paper-vault/core/custody";
import { ByPrincipal, DepositInput } from "@paper-vault/validators";

import { valueOf } from "../rejections.ts";
import { agentProcedure } from "../trpc.ts";

export const custodyRouter = {
  sourceDocuments: agentProcedure
    .input(ByPrincipal)
    .query(({ ctx, input }) =>
      valueOf(
        listSourceDocuments(ctx.ports.custody)(ctx.actor, input.principalId),
      ),
    ),
  handwrittenSignatures: agentProcedure
    .input(ByPrincipal)
    .query(({ ctx, input }) =>
      valueOf(
        listHandwrittenSignatures(ctx.ports.custody)(
          ctx.actor,
          input.principalId,
        ),
      ),
    ),
  deposit: agentProcedure
    .input(DepositInput)
    .mutation(async ({ ctx, input: { contentsBase64, ...described } }) =>
      valueOf(
        await deposit(ctx.ports.custody)(ctx.actor, {
          ...described,
          contents: contentsBase64.map((content) =>
            Buffer.from(content, "base64"),
          ),
        }),
      ),
    ),
} satisfies TRPCRouterRecord;
