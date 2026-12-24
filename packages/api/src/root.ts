import { accessRouter } from "./router/access.ts";
import { custodyRouter } from "./router/custody.ts";
import { issuanceRouter } from "./router/issuance.ts";
import { router } from "./trpc.ts";

export const appRouter = router({
  access: accessRouter,
  custody: custodyRouter,
  issuance: issuanceRouter,
});

export type AppRouter = typeof appRouter;
