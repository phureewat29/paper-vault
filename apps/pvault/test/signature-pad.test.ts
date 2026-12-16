import assert from "node:assert/strict";
import { test } from "node:test";

import { ok } from "@paper-vault/core/result";

import { drawOnPad } from "../src/operator/signature-pad.ts";

test("the pad serves one page under a secret path and takes one drawing", async () => {
  const opened = Promise.withResolvers<string>();
  const drawn = drawOnPad(opened.resolve);
  const url = await opened.promise;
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

  const paths = [
    [
      [1, 2],
      [3, 4],
    ],
  ];
  assert.equal((await post(url, { paths })).status, 204);
  assert.deepEqual(await drawn, ok(paths));
  await assert.rejects(fetch(url));
});
