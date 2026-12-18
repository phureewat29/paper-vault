import type { inferRouterInputs } from "@trpc/server";

import type { AppRouter } from "./root.ts";

type RouterInputs = inferRouterInputs<AppRouter>;

export { appRouter } from "./root.ts";
export type { AppRouter, RouterInputs };
export { refusalOf } from "./rejections.ts";
export type { Ports } from "./trpc.ts";
