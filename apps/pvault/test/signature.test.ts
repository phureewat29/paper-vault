import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { z } from "zod";

import { MAIN } from "./env.ts";
import {
  environment,
  file,
  greyPng,
  idOf,
  kindOf,
  NAME,
  pvault,
  read,
} from "./vault.ts";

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

assert.equal(pvault(["init", "--vault-only", "--name", NAME]).status, 0);

const add = (path: string, input: string, ...flags: string[]) =>
  pvault(
    ["signature", "add", "--label", "everyday", ...flags, path],
    environment,
    input,
  );
const listed = () =>
  z
    .array(z.object({ id: z.string(), label: z.string() }))
    .parse(pvault(["signature", "list"]).out);

test("a handwritten signature from an SVG or a photo is kept once the operator has seen it and said yes", () => {
  const refused = add(file("signed.png"), "\n");
  assert.deepEqual(refused.err, { kind: "not_confirmed" });
  assert.match(refused.told, /█/, "the operator sees the signature first");
  assert.match(refused.told, /\[y\/N\]/);
  assert.deepEqual(listed(), []);

  const preview = file("signed-preview.png");
  const fromPhoto = add(file("signed.png"), "yes\n", "--preview", preview);
  assert.equal(fromPhoto.status, 0);
  assert.deepEqual(readFileSync(preview).subarray(1, 4), Buffer.from("PNG"));
  assert.deepEqual(
    add(file("signed.png"), "y\n", "--preview", preview).err,
    { kind: "file_exists", path: preview },
    "a preview never overwrites a file",
  );
  assert.deepEqual(add(file("blank.png"), "y\n").err, {
    kind: "no_ink",
    path: file("blank.png"),
  });
  assert.equal(add(file("signature.svg"), "y\n").status, 0);
  assert.equal(listed().length, 2);
});

test("the signature pad serves one page under a secret path and captures one drawing", async () => {
  const pad = spawn(
    process.execPath,
    [MAIN, "signature", "pad", "--label", "Pad"],
    { env: environment },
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
  assert.equal(listed().at(0)?.label, "Pad", "the latest is listed first");
});

test("a handwritten signature is removed by its id, once", () => {
  const removed = idOf(add(file("signature.svg"), "y\n").out);
  assert.equal(pvault(["signature", "remove", removed]).status, 0);
  assert.equal(
    listed().some(({ id }) => id === removed),
    false,
  );
  assert.equal(
    kindOf(pvault(["signature", "remove", removed]).err),
    "handwritten_signature_not_found",
  );
});
