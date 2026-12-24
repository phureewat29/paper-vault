import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";

import { err } from "@paper-vault/core/result";

import { completeWith } from "../src/openrouter.ts";

const request = { model: "a/b", messages: [], tools: [] };

test("an error OpenRouter sends in a 200 body is the provider's failure, not the model's answer", async (context) => {
  const error = { code: 402, message: "Out of credits" };
  const bodies = [
    { error },
    { choices: [{ message: { content: "Half an ans" }, error }] },
  ];
  const answers = bodies.map((body) => Response.json(body));
  context.mock.method(globalThis, "fetch", () =>
    Promise.resolve(answers.shift()),
  );
  const failure = err({
    kind: "provider_error",
    status: 402,
    message: "Out of credits",
  });
  assert.deepEqual(await completeWith("key")(request), failure);
  assert.deepEqual(await completeWith("key")(request), failure);
});

test("an answer that times out after its 200 is asked for again", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const cutOff = new Response(
    new ReadableStream({
      start: (body) => {
        body.error(new DOMException("Took too long", "TimeoutError"));
      },
    }),
  );
  const answered = { choices: [{ message: { content: "Done." } }] };
  const answers = [cutOff, Response.json(answered)];
  context.mock.method(globalThis, "fetch", () =>
    Promise.resolve(answers.shift()),
  );
  const completed = completeWith("key")(request);
  while (answers.length > 0) {
    await setImmediate();
    context.mock.timers.tick(3_000);
  }
  const completion = await completed;
  assert.ok(completion.ok);
  assert.equal(completion.value.choices[0].message.content, "Done.");
});
