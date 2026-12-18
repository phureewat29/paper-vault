import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));

const Refusal = z.object({ kind: z.string(), message: z.string() });

/** Runs the eval with no environment at all, so no key reaches it and no Trial can start. */
const refusalOf = (...args: readonly string[]) => {
  const run = spawnSync(process.execPath, [MAIN, ...args], {
    env: {},
    encoding: "utf8",
  });
  return {
    status: run.status,
    kind: Refusal.parse(JSON.parse(run.stderr)).kind,
  };
};

test("a run with no OpenRouter key starts no Trial (E4)", () => {
  assert.deepEqual(refusalOf(), { status: 1, kind: "no_api_key" });
});

test("a run refuses an --out folder that exists, before it asks for a key (E5)", (context) => {
  const out = mkdtempSync(join(tmpdir(), "pvault-eval-out-"));
  context.after(() => rmSync(out, { recursive: true, force: true }));
  assert.deepEqual(refusalOf("--out", out), { status: 1, kind: "out_exists" });
});
