import type { Config } from "drizzle-kit";
import { homedir } from "node:os";
import { join } from "node:path";

const home = process.env.PVAULT_HOME ?? join(homedir(), ".paper-vault");

export default {
  schema: "./src/*/repositories.ts",
  out: "./drizzle",
  dialect: "sqlite",
  dbCredentials: { url: join(home, "vault.db") },
  casing: "snake_case",
} satisfies Config;
