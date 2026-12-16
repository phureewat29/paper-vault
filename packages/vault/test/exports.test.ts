import assert from "node:assert/strict";
import { test } from "node:test";

const INTERNALS = [
  "@paper-vault/core/src/issuance/services.ts",
  "@paper-vault/core/src/custody/usecases.ts",
  "@paper-vault/core/src/access/services.ts",
  "@paper-vault/core/src/custody/repositories.ts",
  "@paper-vault/api/src/trpc.ts",
  "@paper-vault/crypto/src/sealing.ts",
  "@paper-vault/pdf/src/compose.ts",
];

const codeOf = (error: unknown) =>
  error instanceof Error && "code" in error ? error.code : undefined;

test("a package's internals cannot be imported from outside it", async () => {
  const outcomes = await Promise.all(
    INTERNALS.map((specifier) =>
      import(specifier).then(() => "imported", codeOf),
    ),
  );
  assert.deepEqual(
    outcomes,
    INTERNALS.map(() => "ERR_PACKAGE_PATH_NOT_EXPORTED"),
  );
});
