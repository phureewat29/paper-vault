import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";

import { MAIN } from "./env.ts";

const scratch = mkdtempSync(join(tmpdir(), "pvault-test-"));
// Not in an after hook: those run in the order they were added, so this one would come before the server stops, and Windows removes no file that is open.
process.once("exit", () => {
  rmSync(scratch, { recursive: true, force: true });
});

/** A path in this test file's own scratch folder. */
export const file = (name: string) => join(scratch, name);

export const NAME = "Phureewat A";

export const environment = {
  // A child on Windows opens no socket without SystemRoot and its kin, which MCP's default environment carries, as clients pass it.
  ...getDefaultEnvironment(),
  // init seeds the vault's time zone from this, which the expiry line is written in.
  TZ: "Asia/Bangkok",
  PVAULT_HOME: file("vault"),
  PVAULT_AGENT_KEY: file("agent.key"),
  PVAULT_URL: "http://127.0.0.1:1",
};

// An outcome is one JSON line, the last. A command that asks the operator something writes the question to stderr first.
export const read = (text: string): unknown => {
  const last = text.trim().split("\n").at(-1) ?? "";
  return last.startsWith("{") || last.startsWith("[")
    ? JSON.parse(last)
    : undefined;
};

export const pvault = (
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

export const Identified = z.object({ id: z.string() });
export const idOf = (out: unknown) => Identified.parse(out).id;
export const kindOf = (value: unknown) =>
  z.object({ kind: z.string() }).parse(value).kind;

/** Makes and registers the Agent key at PVAULT_AGENT_KEY. */
export const enrol = () => {
  const { publicKey, keyId } = z
    .object({ publicKey: z.string(), keyId: z.string() })
    .parse(pvault(["keygen"]).out);
  pvault(["key", "add", "--name", "assistant", "--key", publicKey]);
  return { publicKey, keyId };
};

/** `pvault serve` on a port of its own, until the test file ends. */
export const served = async (): Promise<string> => {
  const serving = spawn(process.execPath, [MAIN, "serve", "--port", "0"], {
    env: environment,
  });
  after(async () => {
    const exited = once(serving, "exit");
    serving.kill();
    await exited;
  });
  const lines: unknown[] = await once(serving.stdout, "data");
  return z.object({ listening: z.url() }).parse(read(String(lines[0])))
    .listening;
};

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
writeFileSync(
  file("signature.svg"),
  '<svg xmlns="http://www.w3.org/2000/svg"><path d="M5 30 C 20 0, 40 60, 60 20 S 90 10, 110 30"/></svg>',
);

const chunk = (type: string, data: Uint8Array): Buffer => {
  const typed = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const framed = Buffer.alloc(typed.length + 8);
  framed.writeUInt32BE(data.length, 0);
  typed.copy(framed, 4);
  framed.writeUInt32BE(crc32(typed), typed.length + 4);
  return framed;
};
export const greyPng = (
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

// Windows keeps no Unix permission bits: Node reports a file it can write as 0o666, and the user profile's ACL guards it.
export const OWNER_ONLY = process.platform === "win32" ? 0o666 : 0o600;
