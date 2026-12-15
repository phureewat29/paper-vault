import type { inferRouterInputs } from "@trpc/server";

import type { AppRouter } from "./root.ts";

type RouterInputs = inferRouterInputs<AppRouter>;

export { appRouter } from "./root.ts";
export { createTRPCContext } from "./trpc.ts";
export type { AppRouter, RouterInputs };
export type { Ports } from "./trpc.ts";
