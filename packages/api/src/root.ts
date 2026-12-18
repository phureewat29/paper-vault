import { accessRouter } from "./router/access.ts";
import { custodyRouter } from "./router/custody.ts";
import { issuanceRouter } from "./router/issuance.ts";
import { verificationRouter } from "./router/verification.ts";
import { router } from "./trpc.ts";

export const appRouter = router({
  access: accessRouter,
  custody: custodyRouter,
  issuance: issuanceRouter,
  verification: verificationRouter,
});

export type AppRouter = typeof appRouter;
