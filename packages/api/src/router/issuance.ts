import type { TRPCRouterRecord } from "@trpc/server";

import type { Delivery } from "@paper-vault/core/issuance";
import {
  exportIssuedPdf,
  finalize,
  listIssuances,
  prepare,
  readIssuance,
  revoke,
} from "@paper-vault/core/issuance";
import {
  ByIssuance,
  ByPrincipal,
  CertifyRequest,
  FinalizeInput,
  RevokeInput,
} from "@paper-vault/validators";

import { valueOf } from "../rejections.ts";
import { agentProcedure } from "../trpc.ts";

/** An issued PDF on the wire: always its outbox path, and its bytes for an Agent that holds `export`. */
const delivered = ({ outboxPath, content }: Delivery) => ({
  outboxPath,
  contentBase64: content && Buffer.from(content).toString("base64"),
});

export const issuanceRouter = {
  prepare: agentProcedure
    .input(CertifyRequest)
    .mutation(async ({ ctx, input }) =>
      valueOf(await prepare(ctx.ports.issuance)(ctx.agent, input)),
    ),
  finalize: agentProcedure
    .input(FinalizeInput)
    .mutation(async ({ ctx, input }) => {
      const { issuance, delivery } = valueOf(
        await finalize(ctx.ports.issuance)(ctx.agent, input),
      );
      return { issuance, ...delivered(delivery) };
    }),
  revoke: agentProcedure
    .input(RevokeInput)
    .mutation(({ ctx, input }) =>
      valueOf(revoke(ctx.ports.issuance)(ctx.actor, input)),
    ),
  list: agentProcedure
    .input(ByPrincipal)
    .query(({ ctx, input }) =>
      valueOf(listIssuances(ctx.ports.issuance)(ctx.actor, input.principalId)),
    ),
  read: agentProcedure
    .input(ByIssuance)
    .query(({ ctx, input }) =>
      valueOf(readIssuance(ctx.ports.issuance)(ctx.actor, input.issuanceId)),
    ),
  export: agentProcedure
    .input(ByIssuance)
    .query(({ ctx, input }) =>
      delivered(
        valueOf(
          exportIssuedPdf(ctx.ports.issuance)(ctx.actor, input.issuanceId),
        ),
      ),
    ),
} satisfies TRPCRouterRecord;
