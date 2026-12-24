import type { Linter } from "eslint";
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import tseslint from "typescript-eslint";

import {
  agentSide,
  domainFiles,
  outsideTheRoot,
  settingsFromEnv,
} from "./boundaries.ts";

const linterWith = (rules: readonly Linter.Config[]) =>
  new ESLint({
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.ts"],
        languageOptions: { parser: tseslint.parser },
        plugins: { "@typescript-eslint": tseslint.plugin },
      },
      ...rules,
    ],
  });

const layers = linterWith([...domainFiles, ...outsideTheRoot]);
const environment = linterWith(settingsFromEnv);
const agent = linterWith(agentSide);

const rulesBrokenBy = async (
  filePath: string,
  code: string,
  eslint = layers,
) => {
  const [result] = await eslint.lintText(code, { filePath });
  return result?.messages.flatMap((message) => message.ruleId ?? []) ?? [];
};
const MODEL = "packages/core/src/issuance/model.ts";
const SERVICES = "packages/core/src/issuance/services.ts";
const USECASES = "packages/core/src/issuance/usecases.ts";
const REPOSITORIES = "packages/core/src/issuance/repositories.ts";
const IMPORTS = ["no-restricted-imports"];
const brokenBy = async (filePath: string, source: string) =>
  rulesBrokenBy(filePath, `import { probe } from "${source}";`);

/** Asserts that each source is refused in the file, naming the source that was not. */
const refusesEach = async (filePath: string, sources: readonly string[]) => {
  const broken = await Promise.all(
    sources.map((source) => brokenBy(filePath, source)),
  );
  assert.deepEqual(
    Object.fromEntries(sources.map((source, at) => [source, broken[at]])),
    Object.fromEntries(sources.map((source) => [source, IMPORTS])),
  );
};

test("model.ts and services.ts import their model, the published language and Result", async () => {
  const allowed = `
    import type { Statement } from "@paper-vault/validators";
    import { ok } from "../result.ts";
    import type { Issuance } from "./model.ts";
  `;
  assert.deepEqual(await rulesBrokenBy(SERVICES, allowed), []);
  assert.deepEqual(await brokenBy(MODEL, "./services.ts"), IMPORTS);
  await refusesEach(SERVICES, [
    "node:fs",
    "@cantoo/pdf-lib",
    "es-toolkit",
    "@paper-vault/crypto",
    "./usecases.ts",
    "./repositories.ts",
    "../custody/model.ts",
  ]);
});

test("model.ts and services.ts are synchronous and take the clock, randomness and settings as parameters", async () => {
  const SYNTAX = ["no-restricted-syntax"];
  assert.deepEqual(
    await rulesBrokenBy(SERVICES, "export const now = () => Date.now();"),
    SYNTAX,
  );
  assert.deepEqual(
    await rulesBrokenBy(SERVICES, "export const now = () => new Date();"),
    SYNTAX,
  );
  assert.deepEqual(
    await rulesBrokenBy(
      SERVICES,
      "export const at = (text: string) => new Date(text);",
    ),
    [],
  );
  assert.deepEqual(
    await rulesBrokenBy(SERVICES, "export const load = async () => 1;"),
    SYNTAX,
  );
  assert.deepEqual(
    await rulesBrokenBy(MODEL, "export const roll = () => Math.random();"),
    SYNTAX,
  );
  assert.deepEqual(
    await rulesBrokenBy(SERVICES, "export const here = () => process.cwd();"),
    SYNTAX,
  );
});

test("usecases.ts adds its storage and es-toolkit, and reaches no other domain", async () => {
  const allowed = `
    import { attempt } from "es-toolkit";
    import { statusOf } from "./services.ts";
    import type { IssuanceStore } from "./repositories.ts";
  `;
  assert.deepEqual(await rulesBrokenBy(USECASES, allowed), []);
  await refusesEach(USECASES, [
    "../audit/usecases.ts",
    "@paper-vault/core/custody",
    "@paper-vault/core/database",
    "better-sqlite3",
    "drizzle-orm",
  ]);
});

test("repositories.ts adds drizzle and the database, and nothing of the domain's decisions", async () => {
  const allowed = `
    import { eq } from "drizzle-orm";
    import { sqliteTable } from "drizzle-orm/sqlite-core";
    import type { Db } from "../database.ts";
    import type { Issuance } from "./model.ts";
  `;
  assert.deepEqual(await rulesBrokenBy(REPOSITORIES, allowed), []);
  await refusesEach(REPOSITORIES, [
    "./services.ts",
    "./usecases.ts",
    "../custody/repositories.ts",
  ]);
});

test("outside the composition root nothing runs the router or releases plaintext", async () => {
  const TYPES = ["@typescript-eslint/no-restricted-imports"];
  const from = (
    names: string,
    source: string,
    filePath = "packages/sdk/src/client.ts",
  ) => rulesBrokenBy(filePath, `import ${names} from "${source}";`);

  assert.deepEqual(await from("type { AppRouter }", "@paper-vault/api"), []);
  assert.deepEqual(await from("{ appRouter }", "@paper-vault/api"), TYPES);
  assert.deepEqual(await from("{ deposit }", "@paper-vault/core/custody"), []);
  assert.deepEqual(
    await from("{ releaseInk }", "@paper-vault/core/custody"),
    TYPES,
  );
  assert.deepEqual(
    await from("{ releaseSourceDocument }", "@paper-vault/core/custody"),
    TYPES,
  );
  assert.deepEqual(
    await from(
      "{ appRouter }",
      "@paper-vault/api",
      "packages/vault/src/serve.ts",
    ),
    [],
    "the composition root runs the router",
  );
});

test("the environment is read through env.ts only", async () => {
  const reads = "export const home = process.env.PVAULT_HOME;";
  assert.deepEqual(
    await rulesBrokenBy("packages/vault/src/serve.ts", reads, environment),
    ["no-restricted-properties"],
  );
  assert.deepEqual(
    await rulesBrokenBy(
      "packages/vault/src/serve.ts",
      'import { env } from "node:process";',
      environment,
    ),
    IMPORTS,
  );
  assert.deepEqual(
    await rulesBrokenBy("apps/pvault/env.ts", reads, environment),
    [],
  );
});

test("the Agent's side reaches the vault through the SDK only", async () => {
  const SYNTAX = ["no-restricted-syntax"];
  const from = (
    source: string,
    filePath = "apps/pvault/src/agent/mcp/probe.ts",
  ) => rulesBrokenBy(filePath, `import { probe } from "${source}";`, agent);

  assert.deepEqual(await from("@paper-vault/sdk"), []);
  assert.deepEqual(await from("@paper-vault/validators"), []);
  assert.deepEqual(await from("@paper-vault/core/result"), []);
  assert.deepEqual(await from("../../files.ts"), []);
  assert.deepEqual(await from("@paper-vault/vault"), SYNTAX);
  assert.deepEqual(await from("@paper-vault/core/database"), SYNTAX);
  assert.deepEqual(await from("@paper-vault/pdf"), SYNTAX);
  assert.deepEqual(await from("@paper-vault/imaging"), SYNTAX);
  assert.deepEqual(await from("@paper-vault/api"), SYNTAX);
  assert.deepEqual(await from("@paper-vault/core/custody"), SYNTAX);
  assert.deepEqual(await from("../../operator/commands.ts"), SYNTAX);
  assert.deepEqual(
    await rulesBrokenBy(
      "apps/pvault/src/agent/mcp/probe.ts",
      'export const vault = () => import("@paper-vault/vault");',
      agent,
    ),
    SYNTAX,
    "a dynamic import is refused as a static one is",
  );
  assert.deepEqual(
    await rulesBrokenBy(
      "apps/pvault/src/agent/mcp/probe.ts",
      'export * from "@paper-vault/vault"; export { vault } from "@paper-vault/vault";',
      agent,
    ),
    [...SYNTAX, ...SYNTAX],
    "so is a re-export",
  );
  assert.deepEqual(
    await from("@paper-vault/vault", "apps/pvault/src/operator/probe.ts"),
    [],
    "the Operator's side runs on the vault's machine",
  );
});
