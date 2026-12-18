import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

// An empty variable counts as unset.
const givenEnv = Object.fromEntries(
  Object.entries(process.env).filter(([, value]) => value !== ""),
);

export const env = z
  .object({
    PVAULT_HOME: z.string().min(1).default(join(homedir(), ".paper-vault")),
    PVAULT_HOST: z.string().min(1).default("127.0.0.1"),
    PVAULT_PORT: z.coerce.number().int().min(1).max(65535).default(4780),
    PVAULT_URL: z.url().default("http://127.0.0.1:4780"),
    PVAULT_AGENT_KEY: z
      .string()
      .min(1)
      .default(join(homedir(), ".paper-vault", "agent.key")),
    PATH: z.string().default(""),
  })
  // Windows names it Path: process.env finds it in any case, a copy of its entries does not.
  .parse({ ...givenEnv, PATH: process.env.PATH });
