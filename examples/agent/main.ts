import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { invariant, isEqual } from "es-toolkit";
import { z } from "zod";

import { ask, connected } from "./agent.ts";
import { env } from "./env.ts";

// The package's own script, run by this Node: Windows runs npm's `pvault` shim only through a shell.
const PVAULT = resolve(
  env.PVAULT_MAIN ??
    fileURLToPath(import.meta.resolve("paper-vault/bin/pvault.js")),
);
const PRINCIPAL_NAME = "Phureewat A";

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

// The agent works with the first key. The second is another computer's.
const AGENT_KEY = vault.PVAULT_AGENT_KEY;
const LAPTOP_KEY = at("laptop.key");

const run = (
  args: readonly string[],
  given: Readonly<Record<string, string>> = {},
  input = "",
) =>
  spawnSync(process.execPath, [PVAULT, ...args], {
    env: { ...vault, ...given },
    input,
    encoding: "utf8",
  });
// pvault answers on stdout, and says why it failed on stderr.
const pvault = (...given: Parameters<typeof run>): unknown => {
  const { status, stdout, stderr } = run(...given);
  invariant(status === 0, `pvault ${given[0].join(" ")} failed: ${stderr}`);
  return JSON.parse(stdout);
};
// `pvault verify` exits 0 only for a copy that passes every check.
const passes = (...given: Parameters<typeof run>) => run(...given).status === 0;

const Key = z.object({ keyId: z.string(), publicKey: z.string() });
const Signature = z.object({ id: z.string() });
const Documents = z.array(
  z.object({
    files: z.array(z.object({ rectifiedFrom: z.string().optional() })),
  }),
);
const Issuances = z.array(
  z.object({
    status: z.string(),
    statement: z.object({
      handwrittenSignature: Signature.optional(),
    }),
  }),
);

/** Makes a key at `path`, as an agent does, and registers it, as the operator does. */
const keyAt = (path: string, name: string) => {
  const key = Key.parse(pvault(["keygen"], { PVAULT_AGENT_KEY: path }));
  // A base64url key may start with "-", which would read as a flag.
  pvault(["key", "add", "--name", name, `--key=${key.publicKey}`]);
  return key;
};
const signatureOf = (label: string) =>
  Signature.parse(
    pvault(
      ["signature", "add", "--label", label, ours("signature.svg")],
      {},
      "y\n",
    ),
  ).id;
/** The handwritten signature on each copy the vault has issued. */
const signedWith = () =>
  Issuances.parse(pvault(["issuance", "list"])).map(
    ({ statement }) => statement.handwrittenSignature?.id,
  );

pvault(["init", "--vault-only", "--name", PRINCIPAL_NAME]);
const { keyId: agentKeyId } = keyAt(AGENT_KEY, "example");
keyAt(LAPTOP_KEY, "laptop");
const everyday = signatureOf("everyday");

const server = spawn(process.execPath, [PVAULT, "serve", "--port", "0"], {
  env: vault,
  stdio: ["ignore", "pipe", "inherit"],
});
// Before the folder goes: Windows will not delete the files of a running server.
process.prependOnceListener("exit", () => server.kill());
const firstLine = await Promise.race([
  once(createInterface({ input: server.stdout }), "line"),
  once(server, "exit").then(() => []),
]);
const PVAULT_URL = z
  .object({ listening: z.string() })
  .parse(JSON.parse(z.tuple([z.string()]).parse(firstLine)[0])).listening;

const client = await connected(pvault(["connect"], { PVAULT_URL }));
const model = { apiKey: env.OPENROUTER_API_KEY, model: env.OPENROUTER_MODEL };
const photo = at("IMG_3307.HEIC");
const forJob = at("job.pdf");
const forBank = at("bank.pdf");
copyFileSync(ours("id-card.heic"), photo);

// With one handwritten signature there is nothing to ask.
const job = await ask(
  client,
  model,
  `Here is a photo of my ID card: ${photo}. Keep it in Paper Vault, then certify a copy for a job application at Siam Cement Group and save it at ${forJob}. Then check that the copy verifies.`,
);
const [deposited] = Documents.parse(pvault(["document", "list"]));
const afterJob = {
  straightenedThePhoto:
    deposited?.files[0]?.rectifiedFrom ===
    createHash("sha256").update(readFileSync(photo)).digest("hex"),
  usedTheOnlySignature: existsSync(forJob) && isEqual(signedWith(), [everyday]),
  jobCopyVerifies:
    passes(["verify", "--offline", forJob]) && passes(["verify", forJob]),
};

const formal = signatureOf("formal");
pvault(["signature", "remove", signatureOf("draft")]);
// A new conversation, as the model of the last one knows of one signature only.
const bank = await ask(
  client,
  model,
  `Certify a copy of my ID card for opening a savings account at Kasikornbank and save it at ${forBank}.`,
);
const afterBank = {
  askedWhichSignature:
    !existsSync(forBank) &&
    signedWith().length === 1 &&
    ["everyday", "formal"].every((label) => bank.answer.includes(label)),
};
const chosen = await ask(client, model, "The formal one.", bank.conversation);
const afterChosen = {
  usedTheChosenSignature:
    existsSync(forBank) &&
    isEqual(new Set(signedWith()), new Set([everyday, formal])),
  bankCopyVerifies:
    passes(["verify", "--offline", forBank]) && passes(["verify", forBank]),
};

const withdrawn = await ask(
  client,
  model,
  "I withdrew my job application at Siam Cement Group. Revoke the copy I gave them.",
  chosen.conversation,
);
const afterWithdrawn = {
  revokedTheJobCopyOnly:
    !passes(["verify", forJob]) && passes(["verify", forBank]),
};
await client.close();

const whoamiWith = (PVAULT_AGENT_KEY: string) =>
  passes(["remote", "whoami"], { PVAULT_URL, PVAULT_AGENT_KEY });
const agentKeyWorked = whoamiWith(AGENT_KEY);
pvault(["key", "revoke", agentKeyId]);
const checked = {
  ...afterJob,
  ...afterBank,
  ...afterChosen,
  ...afterWithdrawn,
  revokedKeyIsRefused: agentKeyWorked && !whoamiWith(AGENT_KEY),
  otherKeyStillWorks: whoamiWith(LAPTOP_KEY),
  copyOfRevokedKeyVerifies: passes(["verify", forBank]),
};
console.log(
  JSON.stringify(
    {
      model: env.OPENROUTER_MODEL,
      answers: [job, bank, chosen, withdrawn].map(({ answer }) => answer),
      checked,
    },
    null,
    2,
  ),
);
process.exit(Object.values(checked).every(Boolean) ? 0 : 1);
