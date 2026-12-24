import type { Linter } from "eslint";
import { defineConfig } from "eslint/config";

const PUBLISHED = "@paper-vault/validators$";
const RESULT = "\\.\\./result\\.ts$";
const MODEL = "\\./model\\.ts$";

/** Restricts a file to the import sources listed, each a regex anchored at the start. */
const importsOnly = (
  allowed: readonly string[],
  message: string,
): Linter.RulesRecord => ({
  "no-restricted-imports": [
    "error",
    { patterns: [{ regex: `^(?!${allowed.join("|")})`, message }] },
  ],
});

const PURE: Linter.RulesRecord = {
  "no-restricted-syntax": [
    "error",
    {
      selector: "AwaitExpression, :function[async=true]",
      message:
        "model.ts and services.ts are synchronous: await in the use case.",
    },
    {
      selector:
        "CallExpression[callee.object.name='Date'][callee.property.name='now'], NewExpression[callee.name='Date'][arguments.length=0]",
      message: "model.ts and services.ts take the time as a parameter.",
    },
    {
      selector:
        "CallExpression[callee.object.name='Math'][callee.property.name='random'], MemberExpression[object.name='process']",
      message:
        "model.ts and services.ts take randomness and settings as parameters.",
    },
  ],
};

/**
 * The files of a domain folder in packages/core. No file reaches another
 * domain: domains meet in packages/vault.
 */
export const domainFiles = defineConfig(
  {
    files: ["packages/core/src/*/model.ts"],
    rules: {
      ...PURE,
      ...importsOnly(
        [RESULT, PUBLISHED],
        "model.ts imports the published language and Result only.",
      ),
    },
  },
  {
    files: ["packages/core/src/*/services.ts"],
    rules: {
      ...PURE,
      ...importsOnly(
        [MODEL, RESULT, PUBLISHED],
        "services.ts imports its model, the published language and Result only.",
      ),
    },
  },
  {
    files: ["packages/core/src/*/usecases.ts"],
    rules: importsOnly(
      [
        "\\./(model|services|repositories)\\.ts$",
        RESULT,
        "es-toolkit$",
        PUBLISHED,
      ],
      "usecases.ts imports its own domain, the published language, Result and es-toolkit only. Reach anything else through its ports.",
    ),
  },
  {
    files: ["packages/core/src/*/repositories.ts"],
    rules: importsOnly(
      [
        MODEL,
        "\\.\\./database\\.ts$",
        "drizzle-orm(/sqlite-core)?$",
        "es-toolkit$",
        PUBLISHED,
      ],
      "repositories.ts imports its model, the database, drizzle, the published language and es-toolkit only.",
    ),
  },
);

/**
 * Everything but the composition root, packages/vault: a client may know the
 * router's types and never run it, and plaintext leaves Custody through
 * `releaseSourceDocument` and `releaseInk` only.
 */
export const outsideTheRoot = defineConfig({
  files: ["**/*.ts"],
  ignores: ["packages/vault/**"],
  rules: {
    "@typescript-eslint/no-restricted-imports": [
      "error",
      {
        paths: [
          {
            name: "@paper-vault/api",
            allowTypeImports: true,
            message:
              "Import only types from @paper-vault/api: only packages/vault runs the router.",
          },
          {
            name: "@paper-vault/core/custody",
            importNames: ["releaseSourceDocument", "releaseInk"],
            message:
              "Only the composition root in packages/vault releases plaintext, to Rendering.",
          },
        ],
      },
    ],
  },
});

const VAULT_CODE =
  "/^(@paper-vault\\/(api|imaging|pdf|vault)|@paper-vault\\/core\\/(access|audit|custody|database|issuance|verification)$|(\\.\\.\\/)+operator\\/)/";

// The Agent's side never imports the vault's code or the Operator's commands (A7).
export const agentSide = defineConfig({
  files: ["apps/pvault/src/agent/**/*.ts"],
  rules: {
    "no-restricted-syntax": [
      "error",
      {
        selector: `:matches(ImportDeclaration, ImportExpression, ExportNamedDeclaration, ExportAllDeclaration)[source.value=${VAULT_CODE}]`,
        message:
          "The Agent's side reaches the vault over signed requests only, through @paper-vault/sdk.",
      },
    ],
  },
});

// Settings are parsed once, in env.ts.
export const settingsFromEnv = defineConfig({
  files: ["**/*.ts"],
  ignores: ["**/env.ts"],
  rules: {
    "no-restricted-properties": [
      "error",
      {
        object: "process",
        property: "env",
        message: "Read settings through env.ts, which parses process.env once.",
      },
    ],
    "no-restricted-imports": [
      "error",
      ...["process", "node:process"].map((name) => ({
        name,
        importNames: ["env"],
        message: "Read settings through env.ts, which parses process.env once.",
      })),
    ],
  },
});
