import { realpathSync } from "node:fs";
import { resolve } from "node:path";

import type { Vault } from "@paper-vault/vault";
import { listAgentKeys, registerAgentKey } from "@paper-vault/core/access";
import { listHandwrittenSignatures } from "@paper-vault/core/custody";
import {
  andThenAsync,
  err,
  gen,
  genAsync,
  map,
  match,
  ok,
  unwrap,
} from "@paper-vault/core/result";

import type { Service } from "./service.ts";
import { env } from "../../env.ts";
import { mcpServerConfiguration, stableNode } from "../agent/connect.ts";
import { agentKeyAt } from "../agent/key.ts";
import { connectAgent } from "../agent/operations.ts";
import { installService } from "./service.ts";

const KEY_NAME = "This computer";

/** Copies print the principal's name and seal it, so none is made up. */
export const NAME_NEEDED = {
  kind: "name_needed",
  message:
    'Give the full name of the person or company whose documents the vault keeps, as copies will print it: pvault init --name "<full name>"',
} as const;

const sameName = (known: string, given: string | undefined) =>
  given === undefined || given === known
    ? ok(known)
    : err({
        kind: "another_principal",
        message: `This vault is ${known}'s, and a vault keeps one principal's documents. Set PVAULT_HOME to another folder, and PVAULT_PORT to another port, for a vault of ${given}.`,
      });

/** This computer's Agent key, made and registered when new. One the Operator revoked stays revoked. */
const agentKeyFor = ({ ports: { access } }: Vault) =>
  gen(function* () {
    const { keyId, publicKey, path } = yield* unwrap(
      agentKeyAt(env.PVAULT_AGENT_KEY),
    );
    const { name } =
      listAgentKeys(access)().find((known) => known.keyId === keyId) ??
      (yield* unwrap(registerAgentKey(access)({ name: KEY_NAME, publicKey })));
    return { keyId, name, publicKey, path };
  });

/** This vault's login service, run by this Node from this script. */
export const serviceOf = (home: string): Service => ({
  home: resolve(home),
  port: env.PVAULT_PORT,
  node: stableNode(env.PATH, process.execPath),
  script: realpathSync(process.argv[1] ?? ""),
});

/**
 * Sets up everything a first copy needs, and keeps whatever is there
 * already, so running it again repairs a setup or takes up an update.
 */
export const setUp = (vault: Vault, name: string | undefined) =>
  genAsync(async function* () {
    const principalName = yield* unwrap(
      sameName(vault.settings.principal.name, name),
    );
    const agentKey = yield* unwrap(agentKeyFor(vault));
    const service = await andThenAsync(
      await installService(serviceOf(vault.home)),
      async (running) =>
        // The Agent's own call proves that the service, the key and the registration work together.
        andThenAsync(
          connectAgent({ url: running.url, agentKeyPath: agentKey.path }),
          async (connected) => map(await connected.whoami(), () => running),
        ),
    );
    const signatures = listHandwrittenSignatures(vault.ports.custody)();
    return {
      ready: service.ok,
      home: vault.home,
      vaultKeyId: vault.vaultKeyId,
      principalName,
      agentKey,
      service: match(service, {
        ok: (running) => ({ state: "running", ...running }),
        err: (failure) => ({ state: "not_running", ...failure }),
      }),
      ...mcpServerConfiguration({
        url: `http://127.0.0.1:${env.PVAULT_PORT}`,
        agentKeyPath: agentKey.path,
        path: env.PATH,
        execPath: process.execPath,
        script: process.argv[1] ?? "",
      }),
      next: [
        ...(signatures.length === 0
          ? [
              "Draw your handwritten signature: pvault signature pad --label everyday",
            ]
          : []),
        "Add mcpServers to your AI app's settings, then restart the app.",
      ],
    };
  });
