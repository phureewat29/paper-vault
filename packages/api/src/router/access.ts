import type { TRPCRouterRecord } from "@trpc/server";

import { whoami } from "@paper-vault/core/access";

import { agentProcedure } from "../trpc.ts";

export const accessRouter = {
  whoami: agentProcedure.query(({ ctx }) =>
    whoami(ctx.ports.access)(ctx.agent),
  ),
} satisfies TRPCRouterRecord;
