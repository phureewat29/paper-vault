import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { test } from "node:test";
import { z } from "zod";

import { MAIN } from "./env.ts";
import {
  enrol,
  environment,
  file,
  idOf,
  kindOf,
  NAME,
  OWNER_ONLY,
  pvault,
  served,
} from "./vault.ts";

test("a failure is JSON on stderr with exit code 1", () => {
  const uninitialised = pvault(["info"]);
  assert.equal(uninitialised.status, 1);
  assert.equal(uninitialised.out, undefined);
  assert.equal(kindOf(uninitialised.err), "not_initialized");

  ["nope", "toString"].forEach((name) => {
    assert.equal(kindOf(pvault([name]).err), "unknown_command", name);
  });
  assert.equal(kindOf(pvault(["key", "add", "--colour", "x"]).err), "usage");
});

test("init makes no vault until it is told whose it is", () => {
  [["init"], ["init", "--vault-only"]].forEach((args) => {
    assert.equal(kindOf(pvault(args).err), "name_needed", args.join(" "));
  });
  assert.equal(existsSync(file("vault")), false);
});

test("words no option takes are refused, so an unquoted purpose is never cut to its first word (F21)", () => {
  [
    ["init", "--name", "Malee", "Sukjai"],
    ["remote", "whoami", "extra"],
    ["remote", "certify", "--purpose", "open", "a", "bank", "account"],
  ].forEach((args) => {
    const { status, err } = pvault(args);
    assert.equal(status, 1);
    assert.equal(kindOf(err), "usage", args.join(" "));
    assert.match(JSON.stringify(err), /quote a value that has spaces/u);
  });
});

test("an Agent's command loads neither native module, and an Operator's command does (F2)", () => {
  const withoutNative = (args: readonly string[]) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        new URL("no-native.ts", import.meta.url).href,
        MAIN,
        ...args,
      ],
      { env: environment, encoding: "utf8" },
    );
  assert.equal(withoutNative(["connect"]).status, 0);
  assert.equal(
    withoutNative(["keygen", "--out", file("native.key")]).status,
    0,
  );
  const failure = z
    .object({ kind: z.literal("unexpected"), message: z.string() })
    .parse(JSON.parse(withoutNative(["info"]).stderr));
  assert.match(
    failure.message,
    /native module loaded: (?:better-sqlite3|sharp)/u,
    "a command that cannot load still fails as JSON (F5)",
  );
});

test("a command reports every path absolute, however it was given", () => {
  assert.deepEqual(pvault(["verify", "--offline", "nope.pdf"]).err, {
    kind: "file_unreadable",
    path: resolve("nope.pdf"),
  });
  const given = relative(process.cwd(), file("relative.key"));
  assert.equal(
    z.object({ path: z.string() }).parse(pvault(["keygen", "--out", given]).out)
      .path,
    file("relative.key"),
  );
  assert.deepEqual(pvault(["keygen", "--out", given]).err, {
    kind: "agent_key_exists",
    path: file("relative.key"),
  });
});

test("an agent certifies a copy with the signature it was told to use, and anyone verifies it", async () => {
  const { vaultKeyId } = z
    .object({ vaultKeyId: z.string() })
    .parse(pvault(["init", "--vault-only", "--name", NAME]).out);
  assert.equal(
    kindOf(pvault(["init", "--vault-only", "--name", NAME]).err),
    "already_initialized",
  );
  assert.equal(
    kindOf(pvault(["init", "--name", "Malee Sukjai"]).err),
    "another_principal",
    "a vault is one principal's",
  );
  assert.equal(statSync(file("vault/vault.key")).mode & 0o777, OWNER_ONLY);

  const add = (path: string) =>
    pvault(["document", "add", "--kind", "national_id", "--label", "ID", path]);
  const document = idOf(add(file("front.png")).out);
  assert.equal(kindOf(add(file("dot.png")).err), "side_not_found");
  const signature = idOf(
    pvault(
      ["signature", "add", "--label", "everyday", file("signature.svg")],
      environment,
      "y\n",
    ).out,
  );

  const key = enrol();
  assert.equal(statSync(file("agent.key")).mode & 0o777, OWNER_ONLY);
  assert.equal(kindOf(pvault(["keygen"]).err), "agent_key_exists");
  assert.equal(
    kindOf(
      pvault(["key", "add", "--name", "twin", "--key", key.publicKey]).err,
    ),
    "key_already_registered",
  );
  const { publicKey: laptop } = z
    .object({ publicKey: z.string() })
    .parse(pvault(["keygen", "--out", file("laptop.key")]).out);
  assert.equal(
    pvault(["key", "add", "--name", "laptop", "--key", laptop]).status,
    0,
  );

  const url = await served();
  const remote = (...args: readonly string[]) =>
    pvault(["remote", ...args], { ...environment, PVAULT_URL: url });
  const me = z
    .object({
      keyId: z.string(),
      agentKeyPath: z.string(),
      vault: z.object({ keyId: z.string(), url: z.string() }).loose(),
    })
    .loose()
    .parse(remote("whoami").out);
  assert.deepEqual(
    [me.keyId, me.agentKeyPath, me.vault.keyId, me.vault.url],
    [key.keyId, file("agent.key"), vaultKeyId, url],
  );
  assert.equal(JSON.stringify(me).includes("privateKey"), false);

  const Held = z.tuple([z.looseObject({ id: z.string() })]);
  assert.equal(Held.parse(remote("documents").out)[0].id, document);
  assert.equal(Held.parse(remote("signatures").out)[0].id, signature);

  const certify = (...flags: readonly string[]) =>
    remote("certify", "--document", document, "--purpose", "visa", ...flags);
  assert.equal(
    kindOf(certify().err),
    "usage",
    "nothing chooses a signature for the user",
  );
  const certified = certify(
    "--signature",
    signature,
    "--line",
    "Certified true copy",
    "--line",
    "For bank use only",
    "--expires",
    "2099-01-01T00:00:00Z",
    "--out",
    file("copy.pdf"),
  );
  const { issuance, savedTo } = z
    .object({
      issuance: z.object({
        id: z.string(),
        status: z.literal("finalized"),
        statement: z.object({
          overlayLines: z.array(z.string()),
          handwrittenSignature: z.object({ id: z.string() }),
          expiresAt: z.string(),
        }),
      }),
      savedTo: z.literal(file("copy.pdf")),
      verificationInstructions: z.string().includes(vaultKeyId),
    })
    .parse(certified.out);
  assert.deepEqual(issuance.statement, {
    overlayLines: ["Certified true copy", "For bank use only"],
    handwrittenSignature: { id: signature },
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
  assert.equal(JSON.stringify(certified.out).includes("content"), false);

  assert.equal(pvault(["verify", "--offline", savedTo]).status, 0);
  assert.equal(pvault(["verify", savedTo]).status, 0);
  assert.equal(remote("verify", savedTo).status, 0);
  writeFileSync(
    file("tampered.pdf"),
    Buffer.concat([readFileSync(savedTo), Buffer.from("\n")]),
  );
  assert.equal(pvault(["verify", "--offline", file("tampered.pdf")]).status, 1);

  writeFileSync(file("kept.txt"), "kept");
  const savers = {
    export: (path: string) =>
      pvault(["issuance", "export", issuance.id, "--out", path]),
    download: (path: string) => remote("download", issuance.id, "--out", path),
  };
  Object.entries(savers).forEach(([name, save]) => {
    assert.equal(save(file(`${name}.pdf`)).status, 0);
    assert.deepEqual(readFileSync(file(`${name}.pdf`)), readFileSync(savedTo));
    assert.deepEqual(save(file("kept.txt")).err, {
      kind: "file_exists",
      path: file("kept.txt"),
    });
  });
  assert.equal(readFileSync(file("kept.txt"), "utf8"), "kept");

  assert.equal(
    pvault(["issuance", "revoke", issuance.id, "--reason", "in error"]).status,
    0,
  );
  assert.equal(pvault(["verify", savedTo]).status, 1);
  assert.equal(pvault(["verify", "--offline", savedTo]).status, 0);

  assert.equal(pvault(["key", "revoke", key.keyId]).status, 0);
  assert.equal(kindOf(remote("whoami").err), "agent_key_revoked");
  assert.deepEqual(
    z
      .array(z.object({ name: z.string(), state: z.string() }))
      .parse(pvault(["key", "list"]).out),
    [
      { name: "assistant", state: "revoked" },
      { name: "laptop", state: "registered" },
    ],
  );

  assert.equal(pvault(["audit", "verify"]).status, 0);
  assert.equal(
    z.array(z.unknown()).parse(pvault(["audit", "log", "--limit", "3"]).out)
      .length,
    3,
  );
});
