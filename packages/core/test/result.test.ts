import assert from "node:assert/strict";
import { test } from "node:test";

import type { Result } from "../src/result.ts";
import {
  all,
  andThen,
  andThenAsync,
  err,
  firstBroken,
  fromNullable,
  gen,
  genAsync,
  map,
  match,
  ok,
  unwrap,
} from "../src/result.ts";

const half = (value: number): Result<number, { kind: "odd" }> =>
  value % 2 === 0 ? ok(value / 2) : err({ kind: "odd" });

test("map and andThen pass a failure through untouched", () => {
  assert.deepEqual(map(half(8), String), ok("4"));
  assert.deepEqual(andThen(half(8), half), ok(2));
  assert.deepEqual(andThen(half(6), half), err({ kind: "odd" }));
  assert.deepEqual(
    fromNullable(undefined, { kind: "none" }),
    err({ kind: "none" }),
  );
});

test("andThenAsync runs a slow next step only after a success", async () => {
  const slowly = (value: number) => Promise.resolve(half(value));
  assert.deepEqual(await andThenAsync(half(8), slowly), ok(2));
  assert.deepEqual(await andThenAsync(half(3), slowly), err({ kind: "odd" }));
});

test("match ends a Result with one branch for each outcome", () => {
  const told = (result: Result<number, { kind: "odd" }>) =>
    match(result, { ok: String, err: ({ kind }) => kind });
  assert.equal(told(half(8)), "4");
  assert.equal(told(half(3)), "odd");
});

test("all gives every value, or the first failure", () => {
  assert.deepEqual(all([half(4), half(8)]), ok([2, 4]));
  assert.deepEqual(all([half(4), half(3), half(5)]), err({ kind: "odd" }));
  assert.deepEqual(all([]), ok([]));
});

test("firstBroken names the first rule that is broken", () => {
  assert.deepEqual(
    firstBroken([
      [false, "a"],
      [true, "b"],
      [true, "c"],
    ]),
    err("b"),
  );
  assert.deepEqual(firstBroken([[false, "a"]]), ok(undefined));
});

test("gen runs steps in order and stops at the first failure", () => {
  const ran: string[] = [];
  const result = gen(function* () {
    const first = yield* unwrap(half(12));
    ran.push("first");
    const second = yield* unwrap(half(first));
    ran.push("second");
    const third = yield* unwrap(half(second));
    ran.push("third");
    return third;
  });

  assert.deepEqual(result, err({ kind: "odd" }));
  assert.deepEqual(ran, ["first", "second"]);
  assert.deepEqual(
    gen(function* () {
      return (yield* unwrap(half(4))) + 1;
    }),
    ok(3),
  );
});

test("genAsync awaits between steps", async () => {
  const result = await genAsync(async function* () {
    const first = yield* unwrap(await Promise.resolve(half(8)));
    return yield* unwrap(half(first + 1));
  });
  assert.deepEqual(result, err({ kind: "odd" }));
});
