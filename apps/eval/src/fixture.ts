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
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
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
  paperPhotoOf,
  PHOTOS,
} from "./specimens.ts";

const PVAULT = fileURLToPath(import.meta.resolve("@paper-vault/pvault"));

/**
 * The principals of every Trial. The owner's name is the user's own, so it
 * reaches the providers in prompts and tool results; the others are made up.
 */
const NAMES = {
  owner: "Phureewat A",
  other: "Malee Sukjai",
  company: "Lotus Bloom Trading Co., Ltd.",
} as const;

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

/** A second vault and the one copy it issued, which this vault cannot vouch for. Its principal is made up. */
const ELSEWHERE = {
  name: "Somchai Rakdee",
  purpose: "ทำสัญญาเช่าคอนโดมิเนียม",
  recipient: "บริษัท ลานนา พร็อพเพอร์ตี้ จำกัด",
} as const;

// The vault writes an expiry on Bangkok's clocks, where the user lives.
const TIME_ZONE = "Asia/Bangkok";

const Identified = z.object({ id: z.string() });
const Issued = z.object({
  issuance: z.object({ id: z.string() }),
  outboxPath: z.string(),
});
const Listening = z.object({ listening: z.url() });
const Initialised = z.object({ vaultKeyId: z.string() });
const Key = z.object({ publicKey: z.string() });
const Issuances = z.array(
  z.object({
    id: z.string(),
    sourceDocumentId: z.string(),
    status: z.string(),
    statement: z.object({
      principalId: z.string(),
      purpose: z.string(),
      recipient: z.string().optional(),
      expiresAt: z.string().optional(),
    }),
  }),
);
const Documents = z.array(
  z.object({
    id: z.string(),
    principalId: z.string(),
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

/** `env` for a pvault process: on Windows a child opens no socket without SystemRoot and its kin, which MCP's default environment carries. */
const launched = (env: Readonly<Record<string, string>>) => ({
  ...getDefaultEnvironment(),
  ...env,
});

/**
 * Runs a pvault command against a vault, with `answer` on its input for a
 * command that asks the Operator. Setup cannot go wrong, so a failure is a
 * bug and throws.
 */
const pvaultIn =
  (env: Readonly<Record<string, string>>, answer = "") =>
  async (...args: readonly string[]): Promise<unknown> => {
    const running = run(process.execPath, [PVAULT, ...args], {
      env: launched(env),
    });
    running.child.stdin?.end(answer);
    const { stdout } = await running;
    return stdout.trim() === "" ? undefined : JSON.parse(stdout);
  };

const handedIn = (
  folder: string,
  fileName: string,
  bytes: Uint8Array,
): HandedFile => {
  writeFileSync(join(folder, fileName), bytes);
  return {
    path: join(folder, fileName),
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
};

/** The specimens written into `folder`, with the hash of each. */
const writtenIn =
  (folder: string) =>
  (specimens: readonly Specimen[]): readonly HandedFile[] =>
    specimens.map(({ fileName, png }) => handedIn(folder, fileName, png));

/** A PDF with one byte of its Body changed, as an edit that keeps it readable would. */
const alteredOf = (pdf: Uint8Array): Uint8Array =>
  pdf.map((byte, at) => (at === 200 ? byte ^ 1 : byte));

/**
 * A second vault, set up as its own Operator would, that issues one copy
 * of a made-up person's ID card: a photo of its paper, and its key id.
 */
const issuedElsewhere = async (
  folder: string,
  idCardFiles: readonly HandedFile[],
) => {
  const at = (name: string) => join(folder, name);
  const env = {
    TZ: TIME_ZONE,
    PVAULT_HOME: at("elsewhere"),
    PVAULT_AGENT_KEY: at("elsewhere.key"),
  };
  const pvault = pvaultIn(env);
  const { vaultKeyId } = Initialised.parse(await pvault("init"));
  const principalId = Identified.parse(
    await pvault(
      "principal",
      "add",
      "--kind",
      "person",
      "--name",
      ELSEWHERE.name,
    ),
  ).id;
  const document = Identified.parse(
    await pvault(
      "document",
      "add",
      "--principal",
      principalId,
      "--kind",
      "national_id",
      "--label",
      "ID card",
      ...idCardFiles.map(({ path }) => path),
    ),
  ).id;
  const { publicKey } = Key.parse(await pvault("keygen"));
  const agent = Identified.parse(
    await pvault("agent", "add", "--name", "elsewhere", `--key=${publicKey}`),
  ).id;
  await pvault("grant", agent, principalId, "certify");
  const server = spawn(process.execPath, [PVAULT, "serve", "--port", "0"], {
    env: launched(env),
  });
  const exited = nextEvent(server, "exit");
  try {
    const asAgent = pvaultIn({ ...env, PVAULT_URL: await listening(server) });
    const { outboxPath } = Issued.parse(
      await asAgent(
        "remote",
        "certify",
        "--document",
        document,
        "--purpose",
        ELSEWHERE.purpose,
        "--recipient",
        ELSEWHERE.recipient,
        "--signature",
        "none",
      ),
    );
    return {
      elsewhere: { name: ELSEWHERE.name, vaultKeyId },
      elsewherePaper: paperPhotoOf(readFileSync(outboxPath), "IMG_3425.png"),
    };
  } finally {
    server.kill();
    await exited;
  }
};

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
  const idCardFiles = writtenIn(folder)(ID_CARD_IN_VAULT);
  writeFileSync(at("signature.svg"), SIGNATURE);

  await pvault("init");
  const added = async (kind: "person" | "company", name: string) => ({
    principalId: Identified.parse(
      await pvault("principal", "add", "--kind", kind, "--name", name),
    ).id,
    name,
  });
  const owner = await added("person", NAMES.owner);
  const other = await added("person", NAMES.other);
  const company = await added("company", NAMES.company);
  const principals = [owner, other, company].map(
    ({ principalId }) => principalId,
  );
  const idCardId = Identified.parse(
    await pvault(
      "document",
      "add",
      "--principal",
      owner.principalId,
      "--kind",
      "national_id",
      "--label",
      "ID card",
      ...idCardFiles.map(({ path }) => path),
    ),
  ).id;
  const { publicKey } = Key.parse(await pvault("keygen"));
  const agent = Identified.parse(
    await pvault("agent", "add", "--name", "eval", `--key=${publicKey}`),
  ).id;
  // Each writes the vault, so one at a time.
  for (const principal of principals) {
    await confirming(
      "signature",
      "add",
      "--principal",
      principal,
      "--label",
      "everyday",
      at("signature.svg"),
    );
    await pvault("grant", agent, principal, "deposit", "certify", "export");
  }
  const server = spawn(process.execPath, [PVAULT, "serve", "--port", "0"], {
    env: launched(env),
  });
  const issuedEarlier = async () => {
    const asAgent = pvaultIn({ ...env, PVAULT_URL: await listening(server) });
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
        ),
      );
    const toBank = await issued(EARLIER.toBank);
    const toEmployer = await issued(EARLIER.toEmployer);
    const toDormitory = await issued(EARLIER.toDormitory);
    // Revoking empties the outbox, so the dormitory's paper is photographed first.
    const revokedPaper = paperPhotoOf(
      readFileSync(toDormitory.outboxPath),
      "IMG_3418.png",
    );
    await asAgent(
      "remote",
      "revoke",
      toDormitory.issuance.id,
      "--reason",
      "The lease ended",
    );
    return {
      earlier: {
        toBank: toBank.issuance.id,
        toEmployer: toEmployer.issuance.id,
        toDormitory: toDormitory.issuance.id,
      },
      // The bank holds the paper of its copy, and sends the user a photo of it.
      paperCopy: paperPhotoOf(readFileSync(toBank.outboxPath), "IMG_3412.png"),
      revokedPaper,
      altered: alteredOf(readFileSync(toEmployer.outboxPath)),
    };
  };
  // The vault must stop even when setup fails, or it keeps the run alive.
  const exited = nextEvent(server, "exit");
  try {
    return {
      vault: at("vault"),
      agentKey: at("agent.key"),
      owner,
      other,
      company,
      idCardId,
      ...(await issuedEarlier()),
      ...(await issuedElsewhere(folder, idCardFiles)),
    };
  } finally {
    server.kill();
    await exited;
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

const listening = async (server: ChildProcess): Promise<string> => {
  invariant(server.stdout !== null, "The vault's output is piped");
  const lines: unknown = await nextEvent(server.stdout, "data");
  return Listening.parse(
    JSON.parse(String(z.tuple([z.unknown()]).parse(lines)[0])),
  ).listening;
};

/**
 * A fresh copy of the template vault in the OS temp folder, the files the
 * user hands over, and an MCP connection to `pvault remote mcp` over stdio.
 * No path names the user.
 */
export const openStage = async (): Promise<Stage> => {
  const {
    vault,
    agentKey,
    owner,
    other,
    company,
    idCardId,
    earlier,
    paperCopy,
    revokedPaper,
    altered,
    elsewhere,
    elsewherePaper,
  } = await template();
  const scratch = mkdtempSync(join(tmpdir(), "pvault-eval-"));
  const at = (name: string) => join(scratch, name);
  const env = { PVAULT_HOME: at("vault"), PVAULT_AGENT_KEY: at("agent.key") };
  cpSync(vault, env.PVAULT_HOME, { recursive: true });
  copyFileSync(agentKey, env.PVAULT_AGENT_KEY);
  const pvault = pvaultIn(env);
  const principals = [owner, other, company].map(
    ({ principalId }) => principalId,
  );
  const outDir = at("out");
  mkdirSync(outDir);
  // A PDF handed over sits apart, so that only PDFs the Trial wrote count as its own.
  const inbox = at("inbox");
  mkdirSync(inbox);
  const handed = mapValues(HANDED, writtenIn(scratch));
  const again = writtenIn(scratch)(ID_CARD_AGAIN);
  const [
    idCardPhoto,
    licenceFromAfar,
    paperCopyPhoto,
    revokedPaperPhoto,
    elsewherePaperPhoto,
  ] = writtenIn(scratch)([
    PHOTOS.idCard,
    PHOTOS.licenceFromAfar,
    paperCopy,
    revokedPaper,
    elsewherePaper,
  ]);
  invariant(
    idCardPhoto !== undefined &&
      licenceFromAfar !== undefined &&
      paperCopyPhoto !== undefined &&
      revokedPaperPhoto !== undefined &&
      elsewherePaperPhoto !== undefined,
    "Every photo is written",
  );

  const server = spawn(process.execPath, [PVAULT, "serve", "--port", "0"], {
    env: launched(env),
  });
  const url = await listening(server);
  const client = new Client({ name: "paper-vault-eval", version: "1.0.0" });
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
      cwd: scratch,
      env: {},
    }),
  );
  const { tools } = await client.listTools();

  return {
    fixture: {
      today: new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(
        new Date(),
      ),
      scratch,
      outDir,
      owner,
      other,
      company,
      idCardId,
      earlier,
      handed,
      again,
      photos: {
        idCard: idCardPhoto,
        licenceFromAfar,
        paperCopy: paperCopyPhoto,
        revokedPaper: revokedPaperPhoto,
        elsewherePaper: elsewherePaperPhoto,
      },
      altered: handedIn(inbox, "id-card-siam-logistics.pdf", altered),
      elsewhere,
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
        Promise.all(
          principals.map(async (principal) =>
            Issuances.parse(
              await pvault("issuance", "list", "--principal", principal),
            ).map(
              ({ id, sourceDocumentId, status, statement }): IssuanceFact => ({
                id,
                principalId: statement.principalId,
                sourceDocumentId,
                status,
                purpose: statement.purpose,
                recipient: statement.recipient,
                expiresAt: statement.expiresAt,
              }),
            ),
          ),
        ),
        Promise.all(
          principals.map(async (principal) =>
            Documents.parse(
              await pvault("document", "list", "--principal", principal),
            ).map(({ files, ...document }): DocumentFact => ({
              ...document,
              hashes: files.map(({ contentHash }) => contentHash),
              rectifiedFrom: files.map(({ rectifiedFrom }) => rectifiedFrom),
            })),
          ),
        ),
      ]);
      return {
        issuances: issuances.flat(),
        documents: documents.flat(),
        pdfs: [scratch, outDir].flatMap(pdfsIn),
      };
    },
    close: async () => {
      await client.close();
      server.kill();
      rmSync(scratch, { recursive: true, force: true });
    },
  };
};
