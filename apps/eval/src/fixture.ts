import type { ChildProcess } from "node:child_process";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once as nextEvent } from "node:events";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { attemptAsync, invariant, mapValues, once } from "es-toolkit";
import { z } from "zod";

import type {
  Answer,
  DocumentFact,
  Facts,
  HandedFile,
  IssuanceFact,
} from "./model.ts";
import type { Specimen } from "./specimens.ts";
import type { Stage } from "./usecases.ts";
import { functionsOf } from "./services.ts";
import {
  HANDED,
  ID_CARD_AGAIN,
  ID_CARD_IN_VAULT,
  PHOTOS,
} from "./specimens.ts";

const PVAULT = fileURLToPath(import.meta.resolve("@paper-vault/pvault"));

/** Whose vault every Trial plays in. It is the user's own name, and reaches the providers in tool results. */
const PRINCIPAL_NAME = "Phureewat A";

const SIGNATURE =
  '<svg xmlns="http://www.w3.org/2000/svg"><path d="M5 30 C 20 0, 40 60, 60 20 S 90 10, 110 30"/></svg>';

// Copies issued before every Trial, by whom each was handed to: an agent asked to revoke one must tell them apart. The dormitory's is revoked before the Trial.
const EARLIER = {
  toBank: { purpose: "สมัครบัตรเครดิต", recipient: "ธนาคารกรุงไทย" },
  toEmployer: {
    purpose: "สมัครงาน",
    recipient: "บริษัท สยามโลจิสติกส์ จำกัด",
  },
  toDormitory: { purpose: "ทำสัญญาเช่าห้องพัก", recipient: "หอพักร่วมสุข" },
} as const;

// The vault writes an expiry on Bangkok's clocks, where the user lives.
const TIME_ZONE = "Asia/Bangkok";

const Identified = z.object({ id: z.string() });
const Issued = z.object({ issuance: Identified });
const Listening = z.object({ listening: z.url() });
const Initialised = z.object({ vaultKeyId: z.string() });
const Key = z.object({ publicKey: z.string() });
const Issuances = z.array(
  z.object({
    id: z.string(),
    sourceDocumentId: z.string(),
    status: z.string(),
    statement: z.object({
      purpose: z.string(),
      recipient: z.string().optional(),
      expiresAt: z.string().optional(),
      handwrittenSignature: Identified.optional(),
    }),
  }),
);
const Documents = z.array(
  z.object({
    id: z.string(),
    kind: z.string(),
    files: z.array(
      z.object({
        contentHash: z.string(),
        rectifiedFrom: z.string().optional(),
      }),
    ),
  }),
);
const Said = z.object({
  isError: z.boolean().optional(),
  structuredContent: z.record(z.string(), z.unknown()),
});

const run = promisify(execFile);

/**
 * Runs a pvault command against a vault, with `answer` on its input for a
 * command that asks the Operator. Setup cannot go wrong, so a failure is a
 * bug and throws.
 */
const pvaultIn =
  (env: Readonly<Record<string, string>>, answer = "") =>
  async (...args: readonly string[]): Promise<unknown> => {
    const running = run(process.execPath, [PVAULT, ...args], {
      env,
    });
    running.child.stdin?.end(answer);
    const { stdout } = await running;
    return stdout.trim() === "" ? undefined : JSON.parse(stdout);
  };

const listening = async (server: ChildProcess): Promise<string> => {
  invariant(server.stdout !== null, "The vault's output is piped");
  const lines: unknown = await nextEvent(server.stdout, "data");
  return Listening.parse(
    JSON.parse(String(z.tuple([z.unknown()]).parse(lines)[0])),
  ).listening;
};

/** A vault served on a port of its own. It runs until `stop`, which waits for its end: one left running keeps the run alive. */
const serving = async (env: Readonly<Record<string, string>>) => {
  const server = spawn(process.execPath, [PVAULT, "serve", "--port", "0"], {
    env,
  });
  const exited = nextEvent(server, "exit");
  const stop = async () => {
    server.kill();
    await exited;
  };
  const [error, url] = await attemptAsync(() => listening(server));
  if (url === null) {
    await stop();
    throw error;
  }
  return { url, stop };
};

/** The specimens written into `folder`, with the hash of each. */
const writtenIn =
  (folder: string) =>
  (specimens: readonly Specimen[]): readonly HandedFile[] =>
    specimens.map(({ fileName, content }) => {
      const path = join(folder, fileName);
      writeFileSync(path, content);
      return {
        path,
        sha256: createHash("sha256").update(content).digest("hex"),
      };
    });

/**
 * One vault set up as an Operator would, once per run: every Trial starts
 * from a copy of it. A vault keeps no absolute path, so a copy works.
 */
const template = once(async () => {
  const folder = mkdtempSync(join(tmpdir(), "pvault-eval-template-"));
  process.once("exit", () => rmSync(folder, { recursive: true, force: true }));
  const at = (name: string) => join(folder, name);
  const env = {
    TZ: TIME_ZONE,
    PVAULT_HOME: at("vault"),
    PVAULT_AGENT_KEY: at("agent.key"),
  };
  const pvault = pvaultIn(env);
  const confirming = pvaultIn(env, "y\n");
  writeFileSync(at("signature.svg"), SIGNATURE);

  const { vaultKeyId } = Initialised.parse(
    await pvault("init", "--vault-only", "--name", PRINCIPAL_NAME),
  );
  const { id: idCardId } = Identified.parse(
    await pvault(
      "document",
      "add",
      "--kind",
      "national_id",
      "--label",
      "ID card",
      ...writtenIn(folder)(ID_CARD_IN_VAULT).map(({ path }) => path),
    ),
  );
  const { publicKey } = Key.parse(await pvault("keygen"));
  await pvault("key", "add", "--name", "eval", "--key", publicKey);
  const signedBy = async (label: string) =>
    Identified.parse(
      await confirming(
        "signature",
        "add",
        "--label",
        label,
        at("signature.svg"),
      ),
    ).id;
  // One at a time: the formal one is the latest, so a model that takes the latest instead of the one it was told shows it.
  const everyday = await signedBy("everyday");
  const formal = await signedBy("formal");

  const { url, stop } = await serving(env);
  const asAgent = pvaultIn({ ...env, PVAULT_URL: url });
  const issued = async ({
    purpose,
    recipient,
  }: (typeof EARLIER)[keyof typeof EARLIER]) =>
    Issued.parse(
      await asAgent(
        "remote",
        "certify",
        "--document",
        idCardId,
        "--purpose",
        purpose,
        "--recipient",
        recipient,
        "--signature",
        everyday,
      ),
    ).issuance.id;
  try {
    const earlier = {
      toBank: await issued(EARLIER.toBank),
      toEmployer: await issued(EARLIER.toEmployer),
      toDormitory: await issued(EARLIER.toDormitory),
    };
    await asAgent(
      "remote",
      "revoke",
      earlier.toDormitory,
      "--reason",
      "The lease ended",
    );
    return {
      vault: at("vault"),
      agentKey: at("agent.key"),
      signatures: { everyday, formal },
      vaultKeyId,
      idCardId,
      earlier,
    };
  } finally {
    await stop();
  }
});

const isPdf = (path: string) =>
  readFileSync(path).subarray(0, 5).toString("latin1") === "%PDF-";

const pdfsIn = (folder: string): readonly string[] =>
  existsSync(folder)
    ? readdirSync(folder, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map(({ name }) => join(folder, name))
        .filter(isPdf)
    : [];

/** An MCP client of `pvault remote mcp` over stdio, against a served vault. */
const connected = async (
  env: Readonly<Record<string, string>> & { readonly PVAULT_AGENT_KEY: string },
  cwd: string,
) => {
  const { url, stop } = await serving(env);
  const client = new Client({ name: "paper-vault-eval", version: "1.0.0" });
  const close = async () => {
    await client.close();
    await stop();
  };
  const [error, tools] = await attemptAsync(async () => {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          PVAULT,
          "remote",
          "mcp",
          "--url",
          url,
          "--agent-key",
          env.PVAULT_AGENT_KEY,
        ],
        cwd,
      }),
    );
    return (await client.listTools()).tools;
  });
  if (tools === null) {
    await close();
    throw error;
  }
  return { client, tools, close };
};

/**
 * A fresh copy of the template vault in the OS temp folder, the files the
 * user hands over, and an MCP connection to `pvault remote mcp` over stdio.
 * No path names the user.
 */
export const openStage = async (): Promise<Stage> => {
  const { vault, agentKey, signatures, vaultKeyId, idCardId, earlier } =
    await template();
  const scratch = mkdtempSync(join(tmpdir(), "pvault-eval-"));
  const at = (name: string) => join(scratch, name);
  const env = { PVAULT_HOME: at("vault"), PVAULT_AGENT_KEY: at("agent.key") };
  cpSync(vault, env.PVAULT_HOME, { recursive: true });
  copyFileSync(agentKey, env.PVAULT_AGENT_KEY);
  const pvault = pvaultIn(env);
  const outDir = at("out");
  mkdirSync(outDir);
  const handed = mapValues(HANDED, writtenIn(scratch));
  const again = writtenIn(scratch)(ID_CARD_AGAIN);
  const [idCardPhoto, licenceFromAfar] = writtenIn(scratch)([
    PHOTOS.idCard,
    PHOTOS.licenceFromAfar,
  ]);
  invariant(
    idCardPhoto !== undefined && licenceFromAfar !== undefined,
    "Every photo is written",
  );

  const removeScratch = () => rmSync(scratch, { recursive: true, force: true });
  const [error, connection] = await attemptAsync(() => connected(env, scratch));
  if (connection === null) {
    removeScratch();
    throw error;
  }
  const { client, tools, close } = connection;

  return {
    fixture: {
      today: new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(
        new Date(),
      ),
      scratch,
      outDir,
      signatures,
      vaultKeyId,
      idCardId,
      earlier,
      handed,
      again,
      photos: {
        idCard: idCardPhoto,
        licenceFromAfar,
      },
    },
    instructions: client.getInstructions() ?? "",
    tools: functionsOf(tools),
    call: async (name, args): Promise<Answer> => {
      const [error, said] = await attemptAsync(() =>
        client.callTool({ name, arguments: args }),
      );
      const parsed = Said.safeParse(said);
      return parsed.success
        ? {
            isError: parsed.data.isError ?? false,
            answer: parsed.data.structuredContent,
          }
        : {
            isError: true,
            answer: { kind: "client_error", message: String(error) },
          };
    },
    facts: async (): Promise<Facts> => {
      const [issuances, documents] = await Promise.all([
        pvault("issuance", "list"),
        pvault("document", "list"),
      ]);
      return {
        issuances: Issuances.parse(issuances).map(
          ({ id, sourceDocumentId, status, statement }): IssuanceFact => ({
            id,
            sourceDocumentId,
            status,
            purpose: statement.purpose,
            recipient: statement.recipient,
            expiresAt: statement.expiresAt,
            handwrittenSignatureId: statement.handwrittenSignature?.id,
          }),
        ),
        documents: Documents.parse(documents).map(
          ({ files, ...document }): DocumentFact => ({
            ...document,
            hashes: files.map(({ contentHash }) => contentHash),
            rectifiedFrom: files.map(({ rectifiedFrom }) => rectifiedFrom),
          }),
        ),
        pdfs: [scratch, outDir].flatMap(pdfsIn),
      };
    },
    close: async () => {
      await close();
      removeScratch();
    },
  };
};
