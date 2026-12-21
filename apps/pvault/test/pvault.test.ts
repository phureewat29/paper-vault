import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { attempt, invariant } from "es-toolkit";
import { z } from "zod";

import { err } from "@paper-vault/core/result";

import type { Rejection } from "../src/outcome.ts";
import { TOOLS } from "../src/agent/mcp/tools.ts";
import { MAIN } from "./env.ts";

const scratch = mkdtempSync(join(tmpdir(), "pvault-test-"));
const file = (name: string) => join(scratch, name);
const environment = {
  // A child on Windows opens no socket without SystemRoot and its kin, which MCP's default environment carries, as clients pass it.
  ...getDefaultEnvironment(),
  // init seeds the vault's time zone from this, which the expiry line is written in.
  TZ: "Asia/Bangkok",
  PVAULT_HOME: file("vault"),
  PVAULT_AGENT_KEY: file("agent.key"),
  PVAULT_URL: "http://127.0.0.1:1",
};

// An outcome is one JSON line, the last. A command that asks the operator something writes the question to stderr first.
const read = (text: string): unknown => {
  const last = text.trim().split("\n").at(-1) ?? "";
  return last.startsWith("{") || last.startsWith("[")
    ? JSON.parse(last)
    : undefined;
};
const pvault = (
  args: readonly string[],
  env: Record<string, string> = environment,
  input = "",
) => {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [MAIN, ...args],
    { env, encoding: "utf8", input },
  );
  return { status, out: read(stdout), err: read(stderr), told: stderr };
};
const Identified = z.object({ id: z.string() });
const idOf = (out: unknown) => Identified.parse(out).id;
const Kinded = z.object({ kind: z.string() });
const kindOf = (value: unknown) => Kinded.parse(value).kind;

/** Grey PNGs of 86 by 54 pixels, the shape of a card, and one of a single pixel. */
const IMAGES = {
  "front.png":
    "iVBORw0KGgoAAAANSUhEUgAAAFYAAAA2CAAAAAB4yTFxAAAALElEQVR4nO3MQREAAAwCIPtnM5Qp9tlBANIT0Wq1Wq1Wq9VqtVqtVqvVfm8Hi151g8PIe4UAAAAASUVORK5CYII=",
  "back.png":
    "iVBORw0KGgoAAAANSUhEUgAAAFYAAAA2CAAAAAB4yTFxAAAALElEQVR4nO3MQREAAAwCIPs3sK0p9tlBANIT0Wq1Wq1Wq9VqtVqtVqvVfm8HbR3YG1d7q58AAAAASUVORK5CYII=",
  "dot.png":
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
};
Object.entries(IMAGES).forEach(([name, base64]) => {
  writeFileSync(file(name), Buffer.from(base64, "base64"));
});

const chunk = (type: string, data: Uint8Array): Buffer => {
  const typed = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const framed = Buffer.alloc(typed.length + 8);
  framed.writeUInt32BE(data.length, 0);
  typed.copy(framed, 4);
  framed.writeUInt32BE(crc32(typed), typed.length + 4);
  return framed;
};
const greyPng = (
  width: number,
  height: number,
  greyAt: (x: number, y: number) => number,
): Buffer => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.writeUInt8(8, 8);
  // Each row starts with filter type 0, then one byte per pixel.
  const rows = Uint8Array.from({ length: (width + 1) * height }, (_, at) => {
    const x = (at % (width + 1)) - 1;
    return x < 0 ? 0 : greyAt(x, Math.floor(at / (width + 1)));
  });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", new Uint8Array()),
  ]);
};
// A photo of a signature, a dark wave a pen's width thick, and of blank paper.
writeFileSync(
  file("signed.png"),
  greyPng(900, 400, (x, y) =>
    x > 100 && x < 800 && Math.abs(y - 200 - 80 * Math.sin(x / 60)) < 5
      ? 40
      : 236,
  ),
);
writeFileSync(
  file("blank.png"),
  greyPng(900, 400, () => 236),
);
writeFileSync(
  file("signature.svg"),
  '<svg xmlns="http://www.w3.org/2000/svg"><path d="M5 30 C 20 0, 40 60, 60 20 S 90 10, 110 30"/></svg>',
);

after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

// Windows keeps no Unix permission bits: Node reports a file it can write as 0o666, and the user profile's ACL guards it.
const OWNER_ONLY = process.platform === "win32" ? 0o666 : 0o600;

test("a failure is JSON on stderr with exit code 1", () => {
  const uninitialised = pvault(["info"]);
  assert.equal(uninitialised.status, 1);
  assert.equal(uninitialised.out, undefined);
  assert.equal(kindOf(uninitialised.err), "not_initialized");

  assert.equal(kindOf(pvault(["nope"]).err), "unknown_command");
  const inherited = pvault(["toString"]);
  assert.equal(kindOf(inherited.err), "unknown_command");
  assert.equal(inherited.status, 1);
  assert.equal(
    kindOf(pvault(["principal", "add", "--kind", "robot"]).err),
    "usage",
  );
  assert.equal(
    kindOf(pvault(["principal", "add", "--colour", "red"]).err),
    "usage",
  );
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
  assert.match(
    withoutNative(["info"]).stderr,
    /native module loaded: (?:better-sqlite3|sharp)/u,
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

test("the signature pad serves one page under a secret path and captures one drawing", async () => {
  const home = { ...environment, PVAULT_HOME: file("pad-vault") };
  assert.equal(pvault(["init"], home).status, 0);
  const principal = idOf(
    pvault(
      ["principal", "add", "--kind", "person", "--name", "Malee Sukjai"],
      home,
    ).out,
  );
  const pad = spawn(
    process.execPath,
    [MAIN, "signature", "pad", "--principal", principal, "--label", "Pad"],
    { env: home },
  );
  const told = createInterface({ input: pad.stderr })[Symbol.asyncIterator]();
  const { open: url } = z
    .object({ open: z.url() })
    .parse(read(String((await told.next()).value)));
  const post = (to: string, body: unknown) =>
    fetch(to, { method: "POST", body: JSON.stringify(body) });

  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}$/);
  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<canvas/);
  assert.equal((await fetch(new URL("/", url))).status, 404);
  assert.equal(
    (await post(new URL("/guess", url).href, { paths: [[[1, 2]]] })).status,
    404,
  );
  assert.equal((await post(url, { paths: [[]] })).status, 422);
  assert.equal(
    (await post(url, { paths: [[]], padding: "x".repeat(3_000_000) })).status,
    413,
  );
  assert.equal(
    (await post(url, { image: "data:image/png;base64,AAAA" })).status,
    422,
  );

  const stdout: unknown[] = [];
  pad.stdout.on("data", (chunk: unknown) => stdout.push(chunk));
  const exited = once(pad, "exit");
  const paths = [
    [
      [1, 2],
      [3, 4],
    ],
  ];
  assert.equal((await post(url, { paths })).status, 204);
  assert.deepEqual(await exited, [0, null]);
  assert.equal(
    z.object({ label: z.string() }).parse(read(stdout.map(String).join("")))
      .label,
    "Pad",
  );
  await assert.rejects(fetch(url));
  assert.deepEqual(
    z
      .array(z.object({ label: z.string() }))
      .parse(pvault(["signature", "list", "--principal", principal], home).out)
      .map(({ label }) => label),
    ["Pad"],
  );
});

test("the operator sets up a vault, an agent certifies a copy, and anyone verifies it", async () => {
  const vault = z
    .object({ vaultKeyId: z.string() })
    .parse(pvault(["init"]).out);
  assert.equal(kindOf(pvault(["init"]).err), "already_initialized");
  assert.equal(statSync(file("vault/vault.key")).mode & 0o777, OWNER_ONLY);

  const principal = idOf(
    pvault(["principal", "add", "--kind", "person", "--name", "Phureewat A"])
      .out,
  );
  const document = idOf(
    pvault([
      "document",
      "add",
      "--principal",
      principal,
      "--kind",
      "national_id",
      "--label",
      "ID card",
      file("front.png"),
    ]).out,
  );
  assert.deepEqual(
    pvault([
      "document",
      "add",
      "--principal",
      principal,
      "--kind",
      "national_id",
      "--label",
      "no card in it",
      file("dot.png"),
    ]).err,
    {
      kind: "side_not_found",
      file: 0,
      side: "front",
      widthMm: 85.6,
      heightMm: 53.98,
    },
  );
  const addSignature = (path: string, input: string, ...flags: string[]) =>
    pvault(
      [
        "signature",
        "add",
        "--principal",
        principal,
        "--label",
        "everyday",
        ...flags,
        path,
      ],
      environment,
      input,
    );
  const fromSvg = idOf(addSignature(file("signature.svg"), "y\n").out);

  const refused = addSignature(file("signed.png"), "\n");
  assert.deepEqual(refused.err, { kind: "not_confirmed" });
  assert.match(refused.told, /█/, "the operator sees the signature first");
  assert.match(refused.told, /\[y\/N\]/);
  assert.deepEqual(addSignature(file("signed.png"), "").err, {
    kind: "not_confirmed",
  });
  const fromPhoto = addSignature(
    file("signed.png"),
    "yes\n",
    "--preview",
    file("signed-preview.png"),
  );
  assert.equal(fromPhoto.status, 0);
  const signature = idOf(fromPhoto.out);
  assert.notEqual(signature, fromSvg);
  assert.deepEqual(
    readFileSync(file("signed-preview.png")).subarray(1, 4),
    Buffer.from("PNG"),
  );
  assert.deepEqual(
    addSignature(
      file("signed.png"),
      "y\n",
      "--preview",
      file("signed-preview.png"),
    ).err,
    {
      kind: "file_exists",
      path: file("signed-preview.png"),
    },
    "a preview never overwrites a file",
  );
  assert.deepEqual(addSignature(file("blank.png"), "y\n").err, {
    kind: "no_ink",
    path: file("blank.png"),
  });
  assert.equal(
    kindOf(
      pvault([
        "document",
        "add",
        "--principal",
        principal,
        "--kind",
        "other",
        "--label",
        "x",
        file("signature.svg"),
      ]).err,
    ),
    "unsupported_format",
  );

  const key = z
    .object({ publicKey: z.string(), keyId: z.string() })
    .parse(pvault(["keygen"]).out);
  assert.equal(JSON.stringify(key).includes("privateKey"), false);
  assert.equal(statSync(file("agent.key")).mode & 0o777, OWNER_ONLY);
  assert.equal(kindOf(pvault(["keygen"]).err), "agent_key_exists");

  const agent = idOf(
    pvault(["agent", "add", "--name", "assistant", `--key=${key.publicKey}`])
      .out,
  );
  assert.equal(
    kindOf(
      pvault(["agent", "add", "--name", "twin", `--key=${key.publicKey}`]).err,
    ),
    "key_already_registered",
  );
  // About 1 key in 64 starts with "-": written with "=", it is still a value.
  assert.equal(
    pvault([
      "agent",
      "add",
      "--name",
      "dash",
      "--key=-dG1H_wqdOeZZpxwCkXsxOZeeYjqS32YE2EzCPqxrE8",
    ]).status,
    0,
  );
  assert.equal(
    pvault(["grant", agent, principal, "certify", "export"]).status,
    0,
  );

  const serving = spawn(process.execPath, [MAIN, "serve", "--port", "0"], {
    env: environment,
  });
  const lines: unknown[] = await once(serving.stdout, "data");
  const { listening } = z
    .object({ listening: z.url() })
    .parse(read(String(lines[0])));
  const remote = { ...environment, PVAULT_URL: listening };
  const clients: Client[] = [];

  try {
    const me = z
      .object({
        agentId: z.string(),
        agentKeyPath: z.string(),
        vault: z.object({ keyId: z.string(), url: z.string() }),
      })
      .parse(pvault(["remote", "whoami"], remote).out);
    assert.equal(me.agentId, agent);
    assert.equal(me.vault.keyId, vault.vaultKeyId);
    assert.equal(me.vault.url, listening);
    assert.equal(me.agentKeyPath, file("agent.key"));
    assert.equal(JSON.stringify(me).includes("privateKey"), false);
    assert.equal(
      z
        .array(Identified)
        .parse(
          pvault(["remote", "documents", "--principal", principal], remote).out,
        )[0]?.id,
      document,
    );
    assert.equal(
      z
        .array(Identified)
        .parse(
          pvault(["remote", "signatures", "--principal", principal], remote)
            .out,
        )[0]?.id,
      signature,
    );

    const certified = pvault(
      [
        "remote",
        "certify",
        "--document",
        document,
        "--purpose",
        "เปิดบัญชีธนาคาร",
        "--line",
        "Certified true copy",
        "--line",
        "For bank use only",
        "--expires",
        "2099-01-01T00:00:00Z",
        "--out",
        file("copy.pdf"),
      ],
      remote,
    );
    const { issuance, savedTo } = z
      .object({
        issuance: z.object({
          id: z.string(),
          status: z.string(),
          statement: z.object({
            overlayLines: z.array(z.string()),
            expiresAt: z.string(),
          }),
        }),
        savedTo: z.string(),
      })
      .parse(certified.out);
    assert.equal(issuance.status, "finalized");
    assert.deepEqual(issuance.statement.overlayLines, [
      "Certified true copy",
      "For bank use only",
    ]);
    assert.equal(issuance.statement.expiresAt, "2099-01-01T00:00:00.000Z");
    assert.equal(savedTo, file("copy.pdf"));
    assert.equal(JSON.stringify(certified.out).includes("content"), false);
    assert.equal(
      readFileSync(savedTo).subarray(0, 5).toString("latin1"),
      "%PDF-",
    );

    const offline = pvault(["verify", "--offline", file("copy.pdf")]);
    assert.equal(offline.status, 0);
    assert.equal(
      z.object({ vaultKeyId: z.string() }).parse(offline.out).vaultKeyId,
      vault.vaultKeyId,
      "the check names the vault whose countersignature verifies",
    );
    assert.equal(pvault(["verify", file("copy.pdf")]).status, 0);
    const unsealed = pvault(["verify", "--offline", file("dot.png")]);
    assert.equal(unsealed.status, 1);
    assert.deepEqual(
      z
        .object({ checks: z.array(z.object({ name: z.string() })) })
        .parse(unsealed.out)
        .checks.map(({ name }) => name),
      ["digital_seal_found", "digital_seal_valid", "not_expired"],
      "a photo is checked by its Digital seal",
    );
    assert.equal(
      pvault(["remote", "verify", file("copy.pdf")], remote).status,
      0,
    );

    writeFileSync(
      file("tampered.pdf"),
      Buffer.concat([readFileSync(file("copy.pdf")), Buffer.from("\n")]),
    );
    const tampered = pvault(["verify", "--offline", file("tampered.pdf")]);
    assert.equal(tampered.status, 1);
    assert.equal(
      z.object({ valid: z.boolean() }).parse(tampered.out).valid,
      false,
    );

    assert.equal(
      pvault(["issuance", "export", issuance.id, "--out", file("exported.pdf")])
        .status,
      0,
    );
    assert.deepEqual(
      readFileSync(file("exported.pdf")),
      readFileSync(file("copy.pdf")),
    );
    writeFileSync(file("kept.txt"), "kept");
    assert.deepEqual(
      pvault(["issuance", "export", issuance.id, "--out", file("kept.txt")])
        .err,
      { kind: "file_exists", path: file("kept.txt") },
    );
    assert.equal(readFileSync(file("kept.txt"), "utf8"), "kept");
    assert.equal(
      pvault(
        ["remote", "download", issuance.id, "--out", file("downloaded.pdf")],
        remote,
      ).status,
      0,
    );
    assert.deepEqual(
      readFileSync(file("downloaded.pdf")),
      readFileSync(file("copy.pdf")),
    );
    assert.equal(
      kindOf(
        pvault(
          ["remote", "download", issuance.id, "--out", file("kept.txt")],
          remote,
        ).err,
      ),
      "file_exists",
    );

    const connected = async (
      entry: string,
      env: Record<string, string> = remote,
      flags: readonly string[] = [],
    ) => {
      const client = new Client({ name: "test", version: "1.0.0" });
      clients.push(client);
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [entry, "remote", "mcp", ...flags],
          cwd: scratch,
          env,
        }),
      );
      return client;
    };
    const Said = z.object({
      isError: z.boolean().optional(),
      content: z.tuple([
        z.object({ type: z.literal("text"), text: z.string() }),
      ]),
      structuredContent: z.record(z.string(), z.unknown()),
    });
    /** Every answer is one JSON object, as text and as structured content alike. */
    const caller =
      (client: Client) =>
      async (name: string, args: Record<string, unknown> = {}) => {
        const said = Said.parse(
          await client.callTool({ name, arguments: args }),
        );
        const value = z
          .record(z.string(), z.unknown())
          .parse(JSON.parse(said.content[0].text));
        assert.deepEqual(said.structuredContent, value);
        return { failed: said.isError === true, value };
      };

    const mcp = await connected(MAIN);
    const call = caller(mcp);
    assert.deepEqual(
      [
        mcp.getServerVersion()?.name,
        mcp.getServerVersion()?.title,
        mcp.getServerVersion()?.description,
      ],
      ["paper-vault", "Paper Vault", "A vault for BORING paperwork."],
    );
    assert.deepEqual(mcp.getServerCapabilities()?.tools, {
      listChanged: false,
    });
    const instructions = mcp.getInstructions() ?? "";
    assert.ok(instructions.length <= 4096);
    assert.match(
      instructions.slice(0, 512),
      /whoami first.*absolute path.*PVAULT_URL or --url, which whoami reports as vault\.url; request_failed means nothing answered there\.\n/s,
      "the first paragraph stands alone in 512 characters",
    );
    [
      "certify_copy; then, only after certify_copy has answered with savedTo or outboxPath, verify_copy on that PDF, never in the same batch of calls as certify_copy.",
      "verify_copy also checks a photo or scan of a printed copy.",
      "You need not check the path first: before anything is issued, certify_copy refuses it as folder_not_found, folder_unwritable or file_exists, or as forbidden when the principal's grant lacks export. Then ask the user for another path, or on forbidden whether the copy may stay only in the vault's outbox, and use only what the user answers: never pick a folder or file name yourself, never look at, create or change a folder or file with a shell or any tool outside paper-vault, and never call certify_copy again until the user answers. Until then, skip verify_copy and any other step that uses this copy, say so, and never verify or report another copy in its place.",
      "If the user asks what a document says, tell them that the vault does not reveal it, and offer to certify a copy.",
      "When a hint says to ask the user or the operator, do not retry the refused step or work around it with any tool, such as a shell, and choose no value the user did not give. Finish the other steps the user asked for that do not depend on it, then ask, and end the turn. A step that uses what the refused step would have made, such as verifying its PDF, depends on it: skip it, say so, and never use another copy in its place.",
      "Set handwrittenSignature to 'latest' unless the user asked for no handwritten signature ('none')",
    ].forEach((rule) => {
      assert.ok(instructions.includes(rule), rule);
    });
    assert.doesNotMatch(
      instructions,
      /end the turn there|call no other tool/,
      "a refusal holds back the refused step only, not the user's other steps",
    );
    const { tools } = await mcp.listTools();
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
    const describing = Object.fromEntries(
      tools.map(({ name, description }) => [name, description ?? ""]),
    );
    const fieldOf = (tool: string, field: string) =>
      z
        .object({ description: z.string() })
        .loose()
        .parse(
          tools.find(({ name }) => name === tool)?.inputSchema.properties?.[
            field
          ],
        ).description;
    assert.match(
      fieldOf("certify_copy", "handwrittenSignature"),
      / 'none' places no handwritten signature; the PDF is still signed by the agent and countersigned by the vault\. /,
    );
    assert.match(
      fieldOf("certify_copy", "outputPath"),
      /never look at, create or change a folder or file with a shell or any tool outside paper-vault, and do not call certify_copy again until the user answers\. Until then, skip any step that uses this copy, such as verify_copy, say so, and never verify or report another copy in its place\./,
    );
    assert.match(
      fieldOf("verify_copy", "path"),
      /When the vault runs on this machine, the outboxPath that certify_copy or list_issuances gives is such a path\.$/,
    );
    assert.match(
      describing.verify_copy ?? "",
      /^Checks a certified copy: an issued PDF, or a photo or scan of a printed copy as PNG or JPEG, read by the Digital seal in its QR code\. Call it on a copy you certify only after certify_copy has answered with its savedTo or outboxPath, never in the same batch of calls as certify_copy\. Returns valid, true only when every check passes; issuanceId, the issuance the copy names; vaultKeyId, the key id of the vault whose signature on the copy verifies, absent when none does; for a photo or scan whose seal verifies, digitalSeal: principalName, kind, purpose, recipient, issuedAt and expiresAt; and checks, a list of \{name, passed\}\. A PDF gets these checks: .*attestation_valid \(the agent's attestation over the statement verifies\);.* A photo or scan gets these: digital_seal_found .*digital_seal_valid \(the seal's signature verifies\); not_expired .* the seal covers those words only, so for the picture, ask for the PDF\. A copy from another vault fails issued_by_this_vault: say so, give its vaultKeyId for the user to compare with a key id they trust, and say that only that vault can tell whether it was revoked\.$/,
      "verify_copy waits for the copy it checks, names its result's fields, and says what a seal covers",
    );
    assert.match(
      describing.certify_copy ?? "",
      /Before anything is issued, it refuses an outputPath whose folder is missing or takes no new files, where a file already is, or for a principal whose grant lacks export \(forbidden\); it never overwrites a file\. The result gives issuanceId, .*outboxPath \(where the vault keeps the PDF\) and either savedTo \(the absolute path of the saved file\) or, when outputPath was null, notSaved \(where the PDF is\)\..* statement holds recipient and expiresAt only when they were set\.$/,
      "hosts do not show the model an output schema, so the description names the result's fields",
    );
    assert.match(
      describing.list_issuances ?? "",
      /Each gives id \(the value certify_copy returns as issuanceId\); status; agentId, the agent that issued it; sourceDocumentId; statement, which holds recipient and expiresAt only when they were set;/,
    );
    assert.match(
      describing.whoami ?? "",
      /vault, the vault it talks to, with its url.*by principalId and principalName.*asks the user when no principalName or more than one fits/,
    );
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

    const whoami = await call("whoami");
    assert.equal(whoami.failed, false);
    assert.equal(whoami.value.agentKeyPath, file("agent.key"));
    assert.deepEqual(
      z
        .object({ grants: z.array(z.object({ principalName: z.string() })) })
        .parse(whoami.value)
        .grants.map(({ principalName }) => principalName),
      ["Phureewat A"],
    );
    assert.equal(whoami.value.timeZone, "Asia/Bangkok");
    assert.deepEqual(whoami.value.defaultCertification, [
      "สำเนาถูกต้อง",
      "ใช้สำหรับ {purpose} เท่านั้น",
      "ยื่นต่อ {recipient} เท่านั้น",
      "ใช้ได้ถึง {expiresAt} น.",
      "ห้ามนำไปใช้เพื่อการอื่น",
    ]);
    assert.deepEqual(
      z
        .object({ sourceDocuments: z.array(Identified) })
        .parse((await call("list_documents", { principalId: principal })).value)
        .sourceDocuments.map(({ id }) => id),
      [document],
    );
    assert.deepEqual(
      z
        .object({ handwrittenSignatures: z.array(Identified) })
        .parse(
          (await call("list_signatures", { principalId: principal })).value,
        )
        .handwrittenSignatures.map(({ id }) => id),
      [signature, fromSvg],
      "latest first",
    );

    const Issued = z.object({ issuances: z.array(z.unknown()) });
    const issuedSoFar = async () =>
      Issued.parse(
        (await call("list_issuances", { principalId: principal })).value,
      ).issuances.length;
    const before = await issuedSoFar();
    mkdirSync(file("locked"), { mode: 0o555 });
    // A folder's mode keeps out neither Windows users nor root, so a locked folder is checked only where it refuses a new file.
    const locks =
      attempt(() =>
        writeFileSync(file("locked/probe"), "", { flag: "wx" }),
      )[0] !== null;
    const certifying = {
      sourceDocumentId: document,
      purpose: "ขอวีซ่า",
      recipient: null,
      expiresAt: null,
      overlayLines: null,
      handwrittenSignature: "none",
    };
    const refusals = [
      [{ outputPath: "tool.pdf" }, "invalid_input"],
      [{ outputPath: "~/tool.pdf" }, "invalid_input"],
      [{ outputPath: file("missing/tool.pdf") }, "folder_not_found"],
      [{ outputPath: file("locked/tool.pdf") }, "folder_unwritable"],
      [{ outputPath: file("kept.txt") }, "file_exists"],
      [{ handwrittenSignature: "" }, "invalid_input"],
      [{ handwrittenSignature: null }, "invalid_input"],
      [{ expiresAt: "2099-02-30T00:00:00Z" }, "invalid_input"],
      [{ expiresAt: "2099-06-30T23:59:00+0700" }, "invalid_input"],
      [{ expiresAt: "2099-06-30T23:59:00" }, "invalid_input"],
      [{ colour: "red" }, "invalid_input"],
    ] as const;
    const checked = (value: unknown) =>
      locks || value !== file("locked/tool.pdf");
    for (const [change, kind] of refusals.filter(([change]) =>
      Object.values(change).every(checked),
    )) {
      const refused = await call("certify_copy", { ...certifying, ...change });
      assert.equal(refused.failed, true, JSON.stringify(change));
      assert.equal(kindOf(refused.value), kind, JSON.stringify(change));
    }
    const refusedWith = async (change: Record<string, unknown>) =>
      (await call("certify_copy", { ...certifying, ...change })).value;
    const unmadeCopy =
      "A step that uses this copy, such as verifying or sending it, depends on that answer: the agent skips it for now, says so, and never verifies or reports another copy in its place.";
    const onlyTheUsers = (never: string) =>
      `${unmadeCopy} The agent never ${never} with a shell or any tool outside paper-vault. It uses only a path the user gives, never picks a folder or file name itself, and does not call certify_copy again until the user answers. It passes outputPath null only if the user asks for the copy to stay only in the vault.`;
    const folderMissing = await refusedWith({
      outputPath: file("missing/tool.pdf"),
    });
    const hinted = [
      [
        file("missing/tool.pdf"),
        `Nothing was issued: the folder ${file("missing")} does not exist. The agent's answer asks the user: which path, in a folder that exists, should the copy be saved at? ${onlyTheUsers(`looks at, creates or changes ${file("missing")} or any other folder`)}`,
      ],
      [
        file("locked/tool.pdf"),
        `Nothing was issued: Paper Vault may not write new files in the folder ${file("locked")}. The agent's answer asks the user: which path, in a folder that takes new files, should the copy be saved at? ${onlyTheUsers(`looks at, or changes the permissions of, ${file("locked")} or any other folder`)}`,
      ],
      [
        file("kept.txt"),
        `Nothing was issued: a file is already at ${file("kept.txt")}, and Paper Vault never overwrites one. The agent's answer asks the user: which new file name should the copy be saved as? ${onlyTheUsers(`looks at, moves, renames or deletes ${file("kept.txt")} or any other file`)}`,
      ],
    ].filter(([outputPath]) => checked(outputPath));
    assert.deepEqual(
      await Promise.all(
        hinted.map(
          async ([outputPath]) => (await refusedWith({ outputPath })).hint,
        ),
      ),
      hinted.map(([, hint]) => hint),
      "a refused outputPath holds back this step and the steps that use its copy only, and the answer asks the user a question: no shell, no path of the agent's own, no outbox-only copy, no other copy verified in its place",
    );
    assert.doesNotMatch(
      String(folderMissing.hint),
      /Stop here/,
      "a bare stop reads as a stop to every step",
    );
    assert.deepEqual(
      Object.keys(folderMissing),
      ["kind", "hint", "path"],
      "the hint comes right after kind, ahead of the failure's values",
    );
    const unknownSource = `src_${"0".repeat(32)}`;
    assert.deepEqual(await refusedWith({ sourceDocumentId: unknownSource }), {
      kind: "source_document_not_found",
      sourceDocumentId: unknownSource,
      hint: `Nothing was issued: this vault holds no source document ${unknownSource}. Call list_documents for the principal and certify from an id it lists, or ask the user which document they mean.`,
    });
    const expired = z
      .object({
        kind: z.literal("expiry_not_in_future"),
        expiresAt: z.literal("2000-01-01T00:00:00.000Z"),
        now: z.string(),
        hint: z.string(),
      })
      .strict()
      .parse(await refusedWith({ expiresAt: "2000-01-01T00:00:00Z" }));
    assert.equal(
      expired.hint,
      `Nothing was issued: the expiry 2000-01-01T00:00:00.000Z is not after the vault's time now, ${expired.now}. Ask the user for a later time, or whether the copy may never expire (expiresAt JSON null).`,
    );
    assert.equal(readFileSync(file("kept.txt"), "utf8"), "kept");
    assert.equal(await issuedSoFar(), before);
    const unchosen = await call("certify_copy", {
      ...certifying,
      handwrittenSignature: "",
    });
    assert.deepEqual(
      z
        .object({
          issues: z.array(
            z.object({ field: z.string(), expected: z.string() }),
          ),
        })
        .parse(unchosen.value)
        .issues.map(({ field }) => field),
      ["handwrittenSignature"],
    );
    assert.match(JSON.stringify(unchosen.value), /'latest'.*'none'.*hws_/);

    const viaTool = await call("certify_copy", {
      ...certifying,
      expiresAt: "2099-06-30T23:59:00+07:00",
      outputPath: file("tool.pdf"),
    });
    assert.equal(viaTool.failed, false);
    const certifiedByTool = z
      .object({
        issuanceId: z.string(),
        sourceDocumentId: z.literal(document),
        status: z.literal("finalized"),
        recipient: z.null(),
        expiresAt: z.literal("2099-06-30T16:59:00.000Z"),
        savedTo: z.string(),
        outboxPath: z.string(),
        statement: z
          .object({
            overlayLines: z.array(z.string()),
            expiresAt: z.string(),
          })
          .loose(),
      })
      .strict()
      .parse(viaTool.value);
    assert.equal(certifiedByTool.savedTo, file("tool.pdf"));
    assert.equal(
      certifiedByTool.statement.expiresAt,
      "2099-06-30T16:59:00.000Z",
    );
    assert.deepEqual(certifiedByTool.statement.overlayLines, [
      "สำเนาถูกต้อง",
      "ใช้สำหรับ ขอวีซ่า เท่านั้น",
      "ใช้ได้ถึง 2099-06-30 23:59 น.",
      "ห้ามนำไปใช้เพื่อการอื่น",
    ]);
    assert.equal("recipient" in certifiedByTool.statement, false);
    assert.equal("handwrittenSignature" in certifiedByTool.statement, false);
    assert.doesNotMatch(JSON.stringify(viaTool.value), /content|proof|"state"/);
    assert.equal(await issuedSoFar(), before + 1);
    assert.deepEqual(
      z
        .object({
          valid: z.boolean(),
          issuanceId: z.string(),
          vaultKeyId: z.string(),
        })
        .parse((await call("verify_copy", { path: file("tool.pdf") })).value),
      {
        valid: true,
        issuanceId: certifiedByTool.issuanceId,
        vaultKeyId: vault.vaultKeyId,
      },
      "verify_copy names the issuance the PDF's proof names, and the vault that countersigned it",
    );
    assert.equal(
      kindOf((await call("verify_copy", { path: "tool.pdf" })).value),
      "invalid_input",
    );

    const dot = {
      principalId: principal,
      kind: "other",
      label: "Dot",
      paths: [file("dot.png")],
    };
    const refused = await call("deposit_document", dot);
    assert.equal(refused.failed, true);
    assert.deepEqual(
      Object.entries(refused.value),
      [
        ["kind", "forbidden"],
        [
          "hint",
          `Nothing was deposited: this agent does not hold the deposit capability for ${principal}. The agent's answer asks the user to have the operator grant it with \`pvault grant\`.`,
        ],
        ["need", "deposit"],
        ["principalId", principal],
      ],
      "a refusal from the vault names the need and the principal the call named",
    );
    const stranger = idOf(
      pvault(["principal", "add", "--kind", "company", "--name", "Acme"]).out,
    );
    const ungranted = await call("deposit_document", {
      ...dot,
      principalId: stranger,
    });
    assert.deepEqual(
      [ungranted.failed, ungranted.value],
      [
        true,
        {
          kind: "forbidden",
          hint: `Nothing was deposited: this agent does not hold the deposit capability for ${stranger}. The agent's answer asks the user to have the operator grant it with \`pvault grant\`.`,
          need: "deposit",
          principalId: stranger,
        },
      ],
      "a deposit lists first, and a refused listing still names the deposit's need",
    );
    const unlisted = await call("list_documents", { principalId: stranger });
    assert.deepEqual(
      [unlisted.failed, unlisted.value],
      [
        true,
        {
          kind: "forbidden",
          hint: `This agent has no grant for ${stranger}. The agent's answer asks the user to have the operator grant one with \`pvault grant\`.`,
          need: "any",
          principalId: stranger,
        },
      ],
      "a read refused for need 'any' means the agent has no grant at all",
    );
    assert.equal(
      pvault(["grant", agent, principal, "deposit", "certify", "export"])
        .status,
      0,
    );
    const depositOf = async (kind: string, path: string) =>
      call("deposit_document", {
        principalId: principal,
        kind,
        label: "not cropped",
        paths: [path],
      });
    assert.deepEqual(await depositOf("national_id", file("dot.png")), {
      failed: true,
      value: {
        kind: "side_not_found",
        hint: `Nothing was deposited: the vault found no front of 85.6 × 53.98 mm in ${file("dot.png")}. It looks for the original whole, flat and on its own, so the photo should show all four corners on a plain surface darker or lighter than the original, with nothing over it and no glare. Ask the user to take the photo again, or to scan the original with their phone's document scanner, and to send it at full size, not through a chat app that shrinks photos; the agent never edits an image.`,
        file: 0,
        side: "front",
        widthMm: 85.6,
        heightMm: 53.98,
        path: file("dot.png"),
      },
    });
    assert.match(
      String((await depositOf("passport", file("dot.png"))).value.hint),
      /no data page of 125 × 88 mm/,
      "a hint writes a side in words; the side field keeps its token",
    );
    assert.deepEqual(
      await call("deposit_document", {
        principalId: principal,
        kind: "national_id",
        label: "both sides",
        paths: [file("front.png"), file("back.png")],
      }),
      {
        failed: true,
        value: {
          kind: "too_many_files",
          hint: "Nothing was deposited: this kind of document takes one file per side, at most 1: the front. Deposit again with only those files, in that order; if the user's words do not say which file shows which side, ask the user.",
          sides: ["front"],
        },
      },
    );
    assert.deepEqual((await depositOf("other", file("signature.svg"))).value, {
      kind: "unsupported_format",
      file: 0,
      path: file("signature.svg"),
      hint: `Nothing was deposited: the file ${file("signature.svg")} is not a readable PNG, JPEG or PDF, or it is a PDF given with other files. Ask the user for one PNG or JPEG photo or scan per side, or for one unencrypted PDF on its own; an iPhone saves JPEG with Settings, Camera, Formats, Most Compatible. The agent never converts a file.`,
    });
    const Deposited = z
      .object({
        sourceDocument: Identified,
        duplicateOf: z.array(z.string()),
        hint: z.string(),
      })
      .strict();
    const depositAgain = async (label: string) =>
      Deposited.parse(
        (
          await call("deposit_document", {
            principalId: principal,
            kind: "national_id",
            label,
            paths: [file("front.png")],
          })
        ).value,
      );
    const depositedAgain = await depositAgain("ID card, again");
    assert.notEqual(depositedAgain.sourceDocument.id, document);
    assert.deepEqual(depositedAgain.duplicateOf, [document]);
    assert.equal(
      depositedAgain.hint,
      `This principal already had this document as ${document}. They hold the same files, so a copy from any of them is the same. Tell the user, name ${document} to them, and unless the user names another, certify from the earliest, ${document}.`,
    );
    const depositedThrice = await depositAgain("ID card, a third time");
    assert.deepEqual(
      depositedThrice.duplicateOf,
      [document, depositedAgain.sourceDocument.id],
      "duplicateOf lists the earliest first",
    );
    assert.match(
      depositedThrice.hint,
      new RegExp(
        `as ${document}, ${depositedAgain.sourceDocument.id}\\..*certify from the earliest, ${document}\\.`,
      ),
    );
    const fresh = (await call("deposit_document", dot)).value;
    assert.deepEqual(
      [fresh.duplicateOf, "hint" in fresh],
      [[], false],
      "a deposit that duplicates nothing carries no hint",
    );
    assert.equal(kindOf((await call("no_such_tool")).value), "unknown_tool");

    const keyless = await connected(MAIN, {
      ...remote,
      PVAULT_AGENT_KEY: file("missing.key"),
    });
    assert.equal((await keyless.listTools()).tools.length, 8);
    const keyMissing = await caller(keyless)("whoami");
    assert.equal(keyMissing.failed, true);
    assert.deepEqual(
      [keyMissing.value.kind, keyMissing.value.path],
      ["agent_key_not_found", file("missing.key")],
    );
    assert.equal(
      keyMissing.value.hint,
      `No key file at ${file("missing.key")}. Ask the user to make one with \`pvault keygen\` and have the operator add it with \`pvault agent add\`, or to point PVAULT_AGENT_KEY (or --agent-key of pvault remote mcp) at the key file.`,
    );

    /** A 2026-07-28 client sends no initialize: it discovers, and names its version in each request's _meta. */
    const modern = spawn(process.execPath, [MAIN, "remote", "mcp"], {
      cwd: scratch,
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
      .object({
        supportedVersions: z.array(z.string()),
        capabilities: z.object({ tools: z.object({}).loose() }).loose(),
        instructions: z.string(),
      })
      .loose()
      .parse(await ask(1, "server/discover"));
    assert.ok(discovered.supportedVersions.includes("2026-07-28"));
    assert.deepEqual(discovered.capabilities.tools, { listChanged: false });
    assert.equal(discovered.instructions, instructions);
    assert.deepEqual(
      z
        .object({ tools: z.array(z.object({ name: z.string() }).loose()) })
        .parse(await ask(2, "tools/list"))
        .tools.map(({ name }) => name),
      tools.map(({ name }) => name),
    );
    assert.equal(
      z
        .object({ structuredContent: z.object({ agentId: z.string() }) })
        .parse(await ask(3, "tools/call", { name: "whoami", arguments: {} }))
        .structuredContent.agentId,
      agent,
    );
    modern.stdin.end();
    await once(modern, "close");

    const flagged = await connected(
      MAIN,
      {
        PVAULT_URL: "http://127.0.0.1:1",
        PVAULT_AGENT_KEY: file("missing.key"),
      },
      ["--url", listening, "--agent-key", file("agent.key")],
    );
    const viaFlags = await caller(flagged)("whoami");
    assert.equal(
      viaFlags.failed,
      false,
      "the flags win over PVAULT_URL and PVAULT_AGENT_KEY",
    );
    assert.equal(viaFlags.value.agentId, agent);

    // What `pvault connect` prints is all an MCP client needs: started from another folder with none of the vault's settings, it reaches the vault.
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
    const configured = new Client({ name: "test", version: "1.0.0" });
    clients.push(configured);
    await configured.connect(
      new StdioClientTransport({
        command: printed.command,
        args: printed.args,
        cwd: tmpdir(),
      }),
    );
    assert.equal((await caller(configured)("whoami")).value.agentId, agent);

    const unreachable = await connected(MAIN, {
      ...remote,
      PVAULT_URL: "http://127.0.0.1:1",
    });
    const failedRequest = (await caller(unreachable)("whoami")).value;
    assert.equal(failedRequest.kind, "request_failed");
    assert.equal(failedRequest.url, "http://127.0.0.1:1");
    assert.match(
      String(failedRequest.hint),
      /^Nothing answered at http:\/\/127\.0\.0\.1:1, so the vault is not running there\. Ask the user to start it with `pvault serve`/,
      "a hint quotes the failure's values, so a model can pass it on as it stands",
    );

    assert.equal(
      pvault(["issuance", "revoke", issuance.id, "--reason", "issued in error"])
        .status,
      0,
    );
    assert.equal(pvault(["verify", file("copy.pdf")]).status, 1);
    assert.equal(pvault(["verify", "--offline", file("copy.pdf")]).status, 0);
    assert.equal(
      z
        .array(z.unknown())
        .parse(pvault(["issuance", "list", "--principal", principal]).out)
        .length,
      2,
    );
    assert.deepEqual(
      Object.fromEntries(
        z
          .object({
            issuances: z.array(
              z.object({ id: z.string(), outboxPath: z.string().optional() }),
            ),
          })
          .parse(
            (await call("list_issuances", { principalId: principal })).value,
          )
          .issuances.map(({ id, outboxPath }) => [id, outboxPath]),
      ),
      {
        [issuance.id]: undefined,
        [certifiedByTool.issuanceId]: certifiedByTool.outboxPath,
      },
      "the outbox keeps a finalized copy's PDF, and not a revoked one's",
    );

    assert.equal(pvault(["grant", agent, stranger, "certify"]).status, 0);
    assert.equal(
      z
        .object({ savedTo: z.string() })
        .loose()
        .parse(
          (
            await call("certify_copy", {
              ...certifying,
              outputPath: file("exported.by-tool.pdf"),
            })
          ).value,
        ).savedTo,
      file("exported.by-tool.pdf"),
      "export is checked for the source document's principal, not for another the agent may not export for",
    );
    const strangersDocument = idOf(
      pvault([
        "document",
        "add",
        "--principal",
        stranger,
        "--kind",
        "other",
        "--label",
        "Dot",
        file("dot.png"),
      ]).out,
    );
    assert.deepEqual(
      Object.entries(
        (
          await call("certify_copy", {
            ...certifying,
            sourceDocumentId: strangersDocument,
            handwrittenSignature: "latest",
          })
        ).value,
      ),
      [
        ["kind", "no_handwritten_signature"],
        [
          "hint",
          `Nothing was issued: the principal of ${strangersDocument} has no handwritten signature to place. Tell the user, and ask whether to issue the copy without a handwritten signature (handwrittenSignature 'none') or to have the operator add one first, from a photo of it signed on plain paper with \`pvault signature add\`, or drawn with \`pvault signature pad\`.`,
        ],
        ["sourceDocumentId", strangersDocument],
      ],
      "a failure the vault names by its kind alone gets the source document the call named",
    );
    assert.deepEqual(
      (await call("list_issuances", { principalId: stranger })).value,
      { issuances: [] },
    );

    assert.equal(pvault(["grant", agent, principal, "certify"]).status, 0);
    const issuedWithExport = await issuedSoFar();
    const unexported = await refusedWith({
      outputPath: file("unexported.pdf"),
    });
    assert.deepEqual(
      Object.entries(unexported),
      [
        ["kind", "forbidden"],
        [
          "hint",
          `Nothing was issued: this agent does not hold the export capability for ${principal}, so it cannot save the copy at ${file("unexported.pdf")}. The agent's answer asks the user: should the copy be issued to stay only in the vault's outbox, or will you have the operator grant export with \`pvault grant\` first? ${unmadeCopy} The agent calls certify_copy again, with outputPath null, only if the user chooses the outbox.`,
        ],
        ["need", "export"],
        ["principalId", principal],
        ["path", file("unexported.pdf")],
      ],
      "a save path the agent may not export to is refused before anything is issued",
    );
    const unexportedByCli = pvault(
      [
        "remote",
        "certify",
        "--document",
        document,
        "--purpose",
        "ขอวีซ่า",
        "--signature",
        "none",
        "--out",
        file("unexported.pdf"),
      ],
      remote,
    );
    assert.equal(unexportedByCli.status, 1);
    assert.deepEqual(unexportedByCli.err, {
      kind: "forbidden",
      need: "export",
      principalId: principal,
      path: file("unexported.pdf"),
    });
    assert.equal(existsSync(file("unexported.pdf")), false);
    assert.equal(await issuedSoFar(), issuedWithExport);

    const outboxOnly = z
      .object({ outboxPath: z.string(), notSaved: z.string() })
      .loose()
      .parse(
        (await call("certify_copy", { ...certifying, outputPath: null })).value,
      );
    assert.equal(
      outboxOnly.notSaved,
      `The PDF is only in the vault's outbox, at ${outboxOnly.outboxPath}, since no path to save it at was given. Tell the user where it is.`,
      "once the user agrees, the copy is issued to stay in the outbox",
    );
    assert.equal(await issuedSoFar(), issuedWithExport + 1);

    assert.equal(pvault(["grant", agent, principal, "deposit"]).status, 0);
    assert.deepEqual(
      (await call("certify_copy", { ...certifying, outputPath: null })).value,
      {
        kind: "forbidden",
        hint: `Nothing was issued: this agent does not hold the certify capability for the principal of ${document}. The agent's answer asks the user to have the operator grant it with \`pvault grant\`.`,
        need: "certify",
        sourceDocumentId: document,
      },
      "certify_copy names the source document, whose principal the vault refused",
    );
    assert.deepEqual(
      (
        await call("revoke_issuance", {
          issuanceId: certifiedByTool.issuanceId,
          reason: "issued in error",
        })
      ).value,
      {
        kind: "forbidden",
        hint: `Nothing was revoked: this agent does not hold the certify capability for the principal of ${certifiedByTool.issuanceId}. The agent's answer asks the user to have the operator grant it with \`pvault grant\`.`,
        need: "certify",
        issuanceId: certifiedByTool.issuanceId,
      },
    );
    assert.equal(await issuedSoFar(), issuedWithExport + 1);

    const ledger = pvault(["audit", "verify"]);
    assert.equal(ledger.status, 0);
    assert.equal(
      z.object({ valid: z.boolean() }).parse(ledger.out).valid,
      true,
    );
    assert.equal(
      z.array(z.unknown()).parse(pvault(["audit", "log", "--limit", "3"]).out)
        .length,
      3,
    );

    assert.equal(pvault(["agent", "revoke", agent]).status, 0);
    assert.equal(
      kindOf(pvault(["remote", "whoami"], remote).err),
      "agent_revoked",
    );
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    serving.kill();
  }
});

test("a hint states the failure's values and who acts, and a failure without a value its words need has no hint", async () => {
  const whoami = TOOLS.find(({ listing }) => listing.name === "whoami");
  invariant(whoami !== undefined, "whoami is a tool");
  const Answered = z.object({
    structuredContent: z.object({ hint: z.string().optional() }).loose(),
  });
  /** Connecting fails with the failure given, so whoami answers with it. */
  const hintOf = async (failure: Rejection) =>
    Answered.parse(await whoami.answer(() => err(failure), {}))
      .structuredContent.hint;
  const cases: readonly (readonly [Rejection, string | undefined])[] = [
    [
      {
        kind: "no_handwritten_signature",
        sourceDocumentId: `src_${"0".repeat(32)}`,
      },
      `Nothing was issued: the principal of src_${"0".repeat(32)} has no handwritten signature to place. Tell the user, and ask whether to issue the copy without a handwritten signature (handwrittenSignature 'none') or to have the operator add one first, from a photo of it signed on plain paper with \`pvault signature add\`, or drawn with \`pvault signature pad\`.`,
    ],
    [{ kind: "no_handwritten_signature" }, undefined],
    [
      {
        kind: "file_unwritable",
        path: "/out/copy.pdf",
        issuanceId: `iss_${"0".repeat(32)}`,
        outboxPath: "/vault/outbox/copy.pdf",
      },
      "The copy was issued, but could not be saved at /out/copy.pdf. The vault keeps it in its outbox at /vault/outbox/copy.pdf. Tell the user both paths. The agent does not certify again: that would issue a second copy.",
    ],
    [
      { kind: "encrypted_pdf", file: 0, path: "/in/locked.pdf" },
      "Nothing was deposited: the PDF /in/locked.pdf has a password. Ask the user for the PDF without one; the agent never removes a password.",
    ],
    [
      {
        kind: "low_resolution",
        file: 1,
        side: "name_page",
        dpi: 96,
        minimumDpi: 150,
        path: "/in/name.jpg",
      },
      "Nothing was deposited: the name page in /in/name.jpg holds 96 pixels per inch, and a copy needs 150. The photo should be taken closer, with the original filling most of the frame. Ask the user to take the photo again, or to scan the original with their phone's document scanner, and to send it at full size, not through a chat app that shrinks photos; the agent never edits an image.",
    ],
    [
      { kind: "sideways", file: 0, side: "front", path: "/in/id.jpg" },
      "Nothing was deposited: the front in /in/id.jpg lies on its side, and the vault cannot tell which way up it goes. The photo should show the original upright. Ask the user to take the photo again, or to scan the original with their phone's document scanner, and to send it at full size, not through a chat app that shrinks photos; the agent never edits an image.",
    ],
    [
      { kind: "blurry", file: 0, side: "data_page", path: "/in/p.jpg" },
      "Nothing was deposited: the data page in /in/p.jpg is out of focus. The photo should be taken in good light, with the phone held still and focused on the original. Ask the user to take the photo again, or to scan the original with their phone's document scanner, and to send it at full size, not through a chat app that shrinks photos; the agent never edits an image.",
    ],
    [
      { kind: "too_many_files", sides: [] },
      "Nothing was deposited: this kind of document takes one file, a photo, scan or PDF of the whole document. Ask the user which one file to deposit.",
    ],
    [
      { kind: "agent_key_unreadable", path: "/keys/agent.key" },
      "The file at /keys/agent.key is not a key file that `pvault keygen` wrote. Ask the user to point PVAULT_AGENT_KEY (or --agent-key of pvault remote mcp) at the right file.",
    ],
    [
      { kind: "funnel_refused" },
      "The vault refused the request because it came in through Tailscale Funnel, from the internet. Ask the user to stop Tailscale Funnel on the vault's port and to reach the vault inside their tailnet with tailscale serve.",
    ],
    [
      { kind: "too_large" },
      "The vault refused the request as too large, so nothing was deposited or issued: it takes at most 25 MB of files for one document. Ask the user for smaller files; the agent never shrinks or converts a file.",
    ],
    [
      { kind: "unknown_key" },
      "The vault does not know this agent's key. Ask the operator to add it with `pvault agent add` and the public key from `pvault keygen`.",
    ],
    [
      { kind: "agent_revoked" },
      "The operator revoked this agent. Ask the operator to add a new agent key with `pvault agent add`.",
    ],
    [
      {
        kind: "forbidden",
        need: "export",
        principalId: `prn_${"0".repeat(32)}`,
        path: "/out/copy.pdf",
      },
      `Nothing was issued: this agent does not hold the export capability for prn_${"0".repeat(32)}, so it cannot save the copy at /out/copy.pdf. The agent's answer asks the user: should the copy be issued to stay only in the vault's outbox, or will you have the operator grant export with \`pvault grant\` first? A step that uses this copy, such as verifying or sending it, depends on that answer: the agent skips it for now, says so, and never verifies or reports another copy in its place. The agent calls certify_copy again, with outputPath null, only if the user chooses the outbox.`,
    ],
    [
      { kind: "forbidden", need: "any", principalId: `prn_${"1".repeat(32)}` },
      `This agent has no grant for prn_${"1".repeat(32)}. The agent's answer asks the user to have the operator grant one with \`pvault grant\`.`,
    ],
    [{ kind: "forbidden" }, undefined],
    [{ kind: "forbidden", need: "certify" }, undefined],
    [{ kind: "folder_not_found" }, undefined],
    [{ kind: "side_not_found", side: "front" }, undefined],
  ];
  for (const [failure, hint] of cases) {
    assert.equal(await hintOf(failure), hint, JSON.stringify(failure));
  }
});
