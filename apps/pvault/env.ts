import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

import { givenEnv, VaultEnv } from "@paper-vault/vault/env";

export const env = VaultEnv.extend({
  PVAULT_URL: z.url().default("http://127.0.0.1:4780"),
  PVAULT_AGENT_KEY: z
    .string()
    .min(1)
    .default(join(homedir(), ".paper-vault", "agent.key")),
}).parse(givenEnv);
