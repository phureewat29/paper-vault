import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

// An empty variable counts as unset.
export const givenEnv = Object.fromEntries(
  Object.entries(process.env).filter(([, value]) => value !== ""),
);

export const VaultEnv = z.object({
  PVAULT_HOME: z.string().min(1).default(join(homedir(), ".paper-vault")),
  PVAULT_HOST: z.string().min(1).default("127.0.0.1"),
  PVAULT_PORT: z.coerce.number().int().min(1).max(65535).default(4780),
});
