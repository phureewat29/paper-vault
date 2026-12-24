import { z } from "zod";

export const env = z
  .object({
    /** Another pvault to run than the published package's: the sources' `apps/pvault/src/main.ts`, or a build. */
    PVAULT_MAIN: z.string().min(1).optional(),
    OPENROUTER_API_KEY: z
      .string({ error: "Set OPENROUTER_API_KEY to an OpenRouter key." })
      .min(1),
    // The cheapest model that passed every task of the eval.
    OPENROUTER_MODEL: z.string().min(1).default("qwen/qwen4-35b-a3b"),
  })
  .parse(process.env);
