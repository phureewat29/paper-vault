import type { TRPCRouterRecord } from "@trpc/server";

import { verifyWithRegistry } from "@paper-vault/core/verification";
import { VerifyInput } from "@paper-vault/validators";

import { agentProcedure } from "../trpc.ts";

export const verificationRouter = {
  verify: agentProcedure
    .input(VerifyInput)
    .mutation(async ({ ctx, input }) =>
      verifyWithRegistry(ctx.ports.verification)(
        Buffer.from(input.contentBase64, "base64"),
      ),
    ),
} satisfies TRPCRouterRecord;
