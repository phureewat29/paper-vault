import { fileURLToPath } from "node:url";
import { z } from "zod";

/** The pvault script the tests run: the sources, or an installed package's `bin/pvault.js` when PVAULT_MAIN names it, as CI does. */
export const MAIN = z
  .string()
  .min(1)
  .catch(fileURLToPath(new URL("../src/main.ts", import.meta.url)))
  .parse(process.env.PVAULT_MAIN);
