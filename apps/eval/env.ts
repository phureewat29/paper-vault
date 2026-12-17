import { z } from "zod";

export const env = z
  .object({ OPENROUTER_API_KEY: z.string().min(1).optional() })
  .parse(
    Object.fromEntries(
      Object.entries(process.env).filter(([, value]) => value !== ""),
    ),
  );
