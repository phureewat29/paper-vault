import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { attempt } from "es-toolkit";
import { z } from "zod";

import { TOOLS } from "../src/agent/mcp/tools.ts";
import { MAIN } from "./env.ts";
import {
  enrol,
  environment,
  file,
  Identified,
  idOf,
  kindOf,
  NAME,
  pvault,
  served,
} from "./vault.ts";

const { vaultKeyId } = z
  .object({ vaultKeyId: z.string() })
  .parse(pvault(["init", "--vault-only", "--name", NAME]).out);
const { keyId } = enrol();
const document = idOf(
  pvault([
    "document",
    "add",
    "--kind",
    "national_id",
    "--label",
    "ID card",
    file("front.png"),
  ]).out,
);
const url = await served();
const remote = { ...environment, PVAULT_URL: url };

type Started = {
  readonly command?: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: Record<string, string>;
};
const connected = async ({
  command = process.execPath,
  args = [MAIN, "remote", "mcp"],
  cwd = dirname(file("x")),
  env = remote,
}: Started = {}) => {
  const client = new Client({ name: "test", version: "1.0.0" });
  after(() => client.close());
  await client.connect(
    new StdioClientTransport({ command, args: [...args], cwd, env }),
  );
  return client;
};

const Said = z.object({
  isError: z.boolean().optional(),
  content: z.tuple([z.object({ type: z.literal("text"), text: z.string() })]),
  structuredContent: z.record(z.string(), z.unknown()),
});
/** Every answer is one JSON object, as text and as structured content alike. */
const caller =
  (client: Client) =>
  async (name: string, args: Record<string, unknown> = {}) => {
    const said = Said.parse(await client.callTool({ name, arguments: args }));
    assert.deepEqual(JSON.parse(said.content[0].text), said.structuredContent);
    return { failed: said.isError === true, value: said.structuredContent };
  };

const mcp = await connected();
const call = caller(mcp);
const { tools } = await mcp.listTools();
const instructions = mcp.getInstructions() ?? "";

const certifying = {
  sourceDocumentId: document,
  purpose: "ขอวีซ่า",
  recipient: null,
  expiresAt: null,
  overlayLines: null,
  handwrittenSignature: "none",
  outputPath: null,
};
const certify = async (change: Record<string, unknown>) =>
  (await call("certify_copy", { ...certifying, ...change })).value;
const issued = async () =>
  z
    .object({
      issuances: z.array(
        z.object({ id: z.string(), outboxPath: z.string().optional() }),
      ),
    })
    .parse((await call("list_issuances")).value).issuances;

test("the server says what it is, in instructions and descriptions a host can pass on", () => {
  assert.deepEqual(
    [mcp.getServerVersion()?.name, mcp.getServerVersion()?.title],
    ["paper-vault", "Paper Vault"],
  );
  assert.deepEqual(mcp.getServerCapabilities()?.tools, { listChanged: false });
  assert.ok(instructions.length <= 4096);
  assert.ok(
    instructions.indexOf("\n") <= 512,
    "the first paragraph stands alone in 512 characters",
  );
  [instructions, ...tools.map((tool) => JSON.stringify(tool))].forEach(
    (served) => {
      assert.equal(
        served,
        served.normalize("NFKC"),
        "hosts that normalize served text pass it on unchanged",
      );
      assert.doesNotMatch(
        served,
        /unsigned|\b(?:no|a) signature\b/,
        "the glossary never says signature bare: a copy without a handwritten signature is still signed",
      );
    },
  );
});

test("the tools say what they change, and none carries a document's contents or strokes", () => {
  assert.deepEqual(
    Object.fromEntries(
      tools.map(({ name, annotations }) => [
        name,
        [
          annotations?.readOnlyHint,
          annotations?.destructiveHint,
          annotations?.idempotentHint,
          annotations?.openWorldHint,
        ],
      ]),
    ),
    {
      whoami: [true, false, true, false],
      list_documents: [true, false, true, false],
      list_signatures: [true, false, true, false],
      deposit_document: [false, false, false, false],
      certify_copy: [false, false, false, false],
      list_issuances: [true, false, true, false],
      revoke_issuance: [false, true, true, false],
      verify_copy: [true, false, true, false],
    },
  );
  assert.deepEqual(
    tools.map(({ inputSchema }) => inputSchema),
    TOOLS.map(({ listing }) => listing.inputSchema),
    "the wire carries the input schemas that suit strict function calling",
  );
  tools.forEach((tool) => {
    assert.ok(tool.title, tool.name);
    assert.equal(tool.outputSchema?.type, "object", tool.name);
    z.record(z.string(), z.object({ description: z.string() }).loose()).parse(
      tool.inputSchema.properties ?? {},
    );
    assert.doesNotMatch(
      JSON.stringify(tool),
      /"(?:content|contentBase64|contentsBase64|strokes)"/,
      tool.name,
    );
  });
});

test("an agent learns whose vault it is and what it holds", async () => {
  const { value } = await call("whoami");
  assert.deepEqual(
    [value.principalName, value.keyId, value.agentKeyPath, value.timeZone],
    [NAME, keyId, file("agent.key"), "Asia/Bangkok"],
  );
  assert.deepEqual(
    z
      .object({ sourceDocuments: z.array(Identified) })
      .parse((await call("list_documents")).value)
      .sourceDocuments.map(({ id }) => id)
      .slice(0, 1),
    [document],
  );
});

test("the user decides which handwritten signature goes on a copy, unless there is just one", async () => {
  const signatures = async () =>
    z
      .object({
        handwrittenSignatures: z.array(Identified),
        hint: z.string().optional(),
      })
      .parse((await call("list_signatures")).value);
  const added = (label: string) =>
    idOf(
      pvault(
        ["signature", "add", "--label", label, file("signature.svg")],
        environment,
        "y\n",
      ).out,
    );

  assert.match((await signatures()).hint ?? "", /holds no handwritten/);
  const everyday = added("everyday");
  assert.equal((await signatures()).hint, undefined);
  const formal = added("formal");
  const { handwrittenSignatures, hint = "" } = await signatures();
  assert.deepEqual(
    handwrittenSignatures.map(({ id }) => id),
    [formal, everyday],
    "latest first",
  );
  assert.ok(
    hint.includes(`formal (${formal}), everyday (${everyday})`) &&
      hint.includes("ask the user"),
    hint,
  );

  const { statement } = z
    .object({ statement: z.looseObject({ handwrittenSignature: Identified }) })
    .parse(await certify({ handwrittenSignature: everyday }));
  assert.equal(statement.handwrittenSignature.id, everyday);
  const unknown = `hws_${"0".repeat(32)}`;
  assert.equal(
    kindOf(await certify({ handwrittenSignature: unknown })),
    "handwritten_signature_not_found",
  );
});

test("a refused copy is never issued, and its hint comes right after its kind", async () => {
  const before = (await issued()).length;
  writeFileSync(file("kept.txt"), "kept");
  mkdirSync(file("locked"), { mode: 0o555 });
  // A folder's mode keeps out neither Windows users nor root, so a locked folder is checked only where it refuses a new file.
  const locks =
    attempt(() => {
      writeFileSync(file("locked/probe"), "", { flag: "wx" });
    })[0] !== null;
  const refusals = [
    [{ outputPath: "~/tool.pdf" }, "invalid_input"],
    [{ outputPath: file("missing/tool.pdf") }, "folder_not_found"],
    ...(locks
      ? [
          [
            { outputPath: file("locked/tool.pdf") },
            "folder_unwritable",
          ] as const,
        ]
      : []),
    [{ outputPath: file("kept.txt") }, "file_exists"],
    [{ handwrittenSignature: null }, "invalid_input"],
    [{ handwrittenSignature: "latest" }, "invalid_input"],
    [{ expiresAt: "2099-02-30T00:00:00Z" }, "invalid_input"],
    [{ expiresAt: "9999-12-31T23:59:59-07:00" }, "invalid_input"],
    [{ expiresAt: "2099-06-30T23:59:00+0700" }, "invalid_input"],
    [{ expiresAt: "2099-06-30T23:59:00" }, "invalid_input"],
    [{ expiresAt: "2000-01-01T00:00:00Z" }, "expiry_not_in_future"],
    [
      { sourceDocumentId: `src_${"0".repeat(32)}` },
      "source_document_not_found",
    ],
  ] as const;
  for (const [change, kind] of refusals) {
    const refused = await certify(change);
    assert.equal(refused.kind, kind, JSON.stringify(change));
    assert.equal(
      kind === "invalid_input" || Object.keys(refused)[1] === "hint",
      true,
      JSON.stringify(refused),
    );
  }
  assert.equal(readFileSync(file("kept.txt"), "utf8"), "kept");
  assert.equal((await issued()).length, before);
});

test("a copy is issued, saved where asked and verified, or left in the outbox when no path is given", async () => {
  const saved = z
    .object({
      issuanceId: z.string(),
      sourceDocumentId: z.literal(document),
      status: z.literal("finalized"),
      recipient: z.null(),
      expiresAt: z.literal("2099-06-30T16:59:00.000Z"),
      savedTo: z.literal(file("tool.pdf")),
      outboxPath: z.string(),
      statement: z.looseObject({ overlayLines: z.array(z.string()) }),
      verificationInstructions: z.string().includes(vaultKeyId),
      hint: z.string().includes("verificationInstructions"),
    })
    .strict()
    .parse(
      await certify({
        expiresAt: "2099-06-30T23:59:00+07:00",
        outputPath: file("tool.pdf"),
      }),
    );
  assert.deepEqual(saved.statement.overlayLines, [
    "สำเนาถูกต้อง",
    "ใช้สำหรับ ขอวีซ่า เท่านั้น",
    "ใช้ได้ถึง 2099-06-30 23:59 น.",
    "ห้ามนำไปใช้เพื่อการอื่น",
  ]);
  assert.equal("recipient" in saved.statement, false);
  assert.equal("handwrittenSignature" in saved.statement, false);
  assert.doesNotMatch(JSON.stringify(saved), /content|attestation|"state"/);
  const { value: verdict } = await call("verify_copy", { path: saved.savedTo });
  assert.deepEqual(
    [verdict.valid, verdict.issuanceId, verdict.vaultKeyId],
    [true, saved.issuanceId, vaultKeyId],
  );

  const kept = await certify({ outputPath: null });
  assert.ok(String(kept.notSaved).includes(String(kept.outboxPath)));

  await call("revoke_issuance", {
    issuanceId: saved.issuanceId,
    reason: "issued in error",
  });
  const outbox = new Map(
    (await issued()).map(({ id, outboxPath }) => [id, outboxPath]),
  );
  assert.deepEqual(
    [outbox.get(saved.issuanceId), outbox.get(String(kept.issuanceId))],
    [undefined, kept.outboxPath],
    "the outbox keeps a finalized copy's PDF, and not a revoked one's",
  );
});

test("a deposit names the file it refuses, and the documents it duplicates", async () => {
  const deposit = async (kind: string, ...paths: readonly string[]) =>
    (await call("deposit_document", { kind, label: "Offered", paths })).value;

  const unfound = await deposit("passport", file("dot.png"));
  assert.deepEqual(
    [unfound.kind, unfound.side, unfound.path],
    ["side_not_found", "data_page", file("dot.png")],
  );
  assert.match(
    String(unfound.hint),
    /no data page of 125 × 88 mm/,
    "a hint writes a side in words; the side field keeps its token",
  );
  assert.equal(
    kindOf(await deposit("passport", file("front.png"), file("back.png"))),
    "too_many_files",
  );
  const unreadable = await deposit("other", file("signature.svg"));
  assert.deepEqual(
    [unreadable.kind, unreadable.path],
    ["unsupported_format", file("signature.svg")],
  );

  const Deposited = z
    .object({
      sourceDocument: Identified,
      duplicateOf: z.array(z.string()),
      hint: z.string().optional(),
    })
    .strict();
  const again = Deposited.parse(
    await deposit("national_id", file("front.png")),
  );
  assert.notEqual(again.sourceDocument.id, document);
  const thrice = Deposited.parse(
    await deposit("national_id", file("front.png")),
  );
  assert.deepEqual(
    thrice.duplicateOf,
    [document, again.sourceDocument.id],
    "the earliest first",
  );
  assert.ok(thrice.hint?.endsWith(`certify from the earliest, ${document}.`));
  const fresh = Deposited.parse(await deposit("other", file("dot.png")));
  assert.deepEqual([fresh.duplicateOf, fresh.hint], [[], undefined]);
});

test("a server without its key or its vault still lists its tools, and says what is missing", async () => {
  const missing = file("missing.key");
  const keyless = await connected({
    env: { ...remote, PVAULT_AGENT_KEY: missing },
  });
  assert.equal((await keyless.listTools()).tools.length, tools.length);
  const { value } = await caller(keyless)("whoami");
  assert.deepEqual([value.kind, value.path], ["agent_key_not_found", missing]);

  const unreachable = await connected({ env: environment });
  const failed = (await caller(unreachable)("whoami")).value;
  assert.deepEqual(
    [failed.kind, failed.url],
    ["request_failed", environment.PVAULT_URL],
  );
  assert.equal(kindOf((await call("no_such_tool")).value), "unknown_tool");
});

test("what pvault connect prints is all an MCP client needs, from any folder and with none of the vault's settings", async () => {
  const printed = z
    .object({
      mcpServers: z.object({
        "paper-vault": z.object({
          command: z.string(),
          args: z.array(z.string()),
        }),
      }),
    })
    .parse(pvault(["connect"], remote).out).mcpServers["paper-vault"];
  assert.ok(isAbsolute(printed.command), printed.command);
  const configured = await connected({
    ...printed,
    cwd: tmpdir(),
    env: {
      PVAULT_URL: "http://127.0.0.1:1",
      PVAULT_AGENT_KEY: file("missing.key"),
    },
  });
  assert.equal(
    (await caller(configured)("whoami")).value.keyId,
    keyId,
    "its flags win over PVAULT_URL and PVAULT_AGENT_KEY",
  );
});

test("a client of the 2026-07-28 protocol discovers the same server", async () => {
  /** A 2026-07-28 client sends no initialize: it discovers, and names its version in each request's _meta. */
  const modern = spawn(process.execPath, [MAIN, "remote", "mcp"], {
    cwd: dirname(file("x")),
    env: remote,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const replies = createInterface({ input: modern.stdout })[
    Symbol.asyncIterator
  ]();
  const Reply = z.object({ id: z.number(), result: z.looseObject({}) });
  const ask = async (id: number, method: string, params: object = {}) => {
    modern.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": {
              name: "test",
              version: "1.0.0",
            },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      })}\n`,
    );
    const { value } = await replies.next();
    return Reply.parse(JSON.parse(String(value))).result;
  };
  const discovered = z
    .looseObject({
      supportedVersions: z.array(z.string()),
      instructions: z.string(),
    })
    .parse(await ask(1, "server/discover"));
  assert.ok(discovered.supportedVersions.includes("2026-07-28"));
  assert.equal(discovered.instructions, instructions);
  const { structuredContent } = z
    .object({ structuredContent: z.looseObject({ keyId: z.string() }) })
    .parse(await ask(2, "tools/call", { name: "whoami", arguments: {} }));
  assert.equal(structuredContent.keyId, keyId);
  modern.stdin.end();
  await once(modern, "close");
});
