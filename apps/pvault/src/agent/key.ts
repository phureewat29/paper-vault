import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { attempt } from "es-toolkit";
import { z } from "zod";

import type { Result } from "@paper-vault/core/result";
import { err, ok } from "@paper-vault/core/result";
import { generateKeyPair, keyIdOf } from "@paper-vault/crypto";
import { KeyId, PrivateKey, PublicKey } from "@paper-vault/validators";

const AgentKeyFile = z.strictObject({
  privateKey: PrivateKey,
  publicKey: PublicKey,
  keyId: KeyId,
});

type AgentKeyCreated = {
  readonly publicKey: PublicKey;
  readonly keyId: KeyId;
  readonly path: string;
};

const writeNewKey = (path: string): AgentKeyCreated => {
  const { privateKey, publicKey } = generateKeyPair();
  const keyId = keyIdOf(publicKey);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(
    path,
    `${JSON.stringify({ privateKey, publicKey, keyId }, null, 2)}\n`,
    { mode: 0o600, flag: "wx" },
  );
  return { publicKey, keyId, path };
};

/** Prints only the public half: the Operator needs no more (A1). A key file that appears after the check fails the write, so none is overwritten. */
export const createAgentKey = (
  given: string,
): Result<
  AgentKeyCreated,
  { readonly kind: "agent_key_exists"; readonly path: string }
> => {
  const path = resolve(given);
  return existsSync(path)
    ? err({ kind: "agent_key_exists", path })
    : ok(writeNewKey(path));
};

export type AgentKeyFailure =
  | { readonly kind: "agent_key_not_found"; readonly path: string }
  | { readonly kind: "agent_key_unreadable"; readonly path: string };

/** A failure names the file and nothing from inside it: a parser's message could quote the key. */
const keyIn = (path: string): Result<PrivateKey, AgentKeyFailure> => {
  const [, file] = attempt(() =>
    AgentKeyFile.parse(JSON.parse(readFileSync(path, "utf8"))),
  );
  return file === null
    ? err({ kind: "agent_key_unreadable", path })
    : ok(file.privateKey);
};

export const readAgentKey = (
  path: string,
): Result<PrivateKey, AgentKeyFailure> =>
  existsSync(path) ? keyIn(path) : err({ kind: "agent_key_not_found", path });
