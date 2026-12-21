import { z } from "zod";

export const env = z
  .object({
    OPENROUTER_API_KEY: z
      .string({ error: "Set OPENROUTER_API_KEY to an OpenRouter key." })
      .min(1),
    // The cheapest model that passed all 20 tasks of the eval.
    OPENROUTER_MODEL: z.string().min(1).default("qwen/qwen4-35b-a3b"),
  })
  .parse(process.env);
