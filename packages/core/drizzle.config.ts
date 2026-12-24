import type { Config } from "drizzle-kit";

export default {
  schema: "./src/*/repositories.ts",
  out: "./drizzle",
  dialect: "sqlite",
  casing: "snake_case",
} satisfies Config;
