import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { invariant } from "es-toolkit";
import { z } from "zod";

import { ask, connected } from "./agent.ts";
import { env } from "./env.ts";

/**
 * The full loop with the published package: an operator sets up a vault in
 * a scratch folder, the agent deposits an ID card, certifies a copy and
 * checks it, and the operator's own checks of the PDF must pass.
 */

// The package's own script, run by this Node: Windows runs npm's `pvault` shim only through a shell.
const PVAULT = fileURLToPath(import.meta.resolve("paper-vault/bin/pvault.js"));
const HOLDER = "Somchai Jaidee";

const Identified = z.object({ id: z.string() });
const Verdict = z.object({ valid: z.boolean() });

const folder = mkdtempSync(join(tmpdir(), "pvault-example-"));
process.once("exit", () => {
  rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
});
const at = (name: string) => join(folder, name);
const ours = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const vault = {
  ...getDefaultEnvironment(),
  PVAULT_HOME: at("vault"),
  PVAULT_AGENT_KEY: at("agent.key"),
};

type Given = { readonly input?: string; readonly url?: string };

const run = (args: readonly string[], { input = "", url }: Given = {}) =>
  spawnSync(process.execPath, [PVAULT, ...args], {
    env: url === undefined ? vault : { ...vault, PVAULT_URL: url },
    input,
    encoding: "utf8",
  });
const pvault = (args: readonly string[], given: Given = {}): unknown => {
  const { status, stdout } = run(args, given);
  invariant(status === 0, `pvault ${args.join(" ")} failed: ${stdout}`);
  return JSON.parse(stdout);
};
// `pvault verify` exits 1 on a copy that fails, and prints the checks either way.
const verdictOf = (args: readonly string[]) =>
  Verdict.parse(JSON.parse(run(args).stdout)).valid;

pvault(["init"]);
const principal = Identified.parse(
  pvault(["principal", "add", "--kind", "person", "--name", HOLDER]),
).id;
pvault(
  [
    "signature",
    "add",
    "--principal",
    principal,
    "--label",
    "everyday",
    ours("signature.svg"),
  ],
  { input: "y\n" },
);
const { publicKey } = z
  .object({ publicKey: z.string() })
  .parse(pvault(["keygen"]));
// A base64url key may start with "-", which would read as a flag.
const agent = Identified.parse(
  pvault(["agent", "add", "--name", "example", `--key=${publicKey}`]),
).id;
pvault(["grant", agent, principal, "deposit", "certify", "export"]);

const server = spawn(process.execPath, [PVAULT, "serve", "--port", "0"], {
  env: vault,
});
// Before the folder goes: Windows will not delete the files of a running server.
process.prependOnceListener("exit", () => server.kill());
const url = z
  .object({ listening: z.string() })
  .parse(
    JSON.parse(
      String(
        z.tuple([z.unknown()]).parse(await once(server.stdout, "data"))[0],
      ),
    ),
  ).listening;

const client = await connected(pvault(["connect"], { url }));
const idCard = at("id-card.png");
const copy = at("copy.pdf");
copyFileSync(ours("id-card.png"), idCard);
const answer = await ask(
  client,
  `My ID card's front is at ${idCard}. Keep it in Paper Vault, then certify a copy for a job application at Siam Cement Group and save it at ${copy}. Then check that the copy verifies.`,
  { apiKey: env.OPENROUTER_API_KEY, model: env.OPENROUTER_MODEL },
);
await client.close();

invariant(existsSync(copy), `The agent saved no copy. It said: ${answer}`);
const checked = {
  offline: verdictOf(["verify", "--offline", copy]),
  withTheVault: verdictOf(["verify", copy]),
};
console.log(
  JSON.stringify({ model: env.OPENROUTER_MODEL, answer, checked }, null, 2),
);
process.exit(checked.offline && checked.withTheVault ? 0 : 1);
