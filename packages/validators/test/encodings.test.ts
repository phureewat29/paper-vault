import assert from "node:assert/strict";
import { test } from "node:test";

import { Instant } from "../src/index.ts";

test("an Instant is a time on the calendar, to the millisecond, in UTC", () => {
  const accepted = (text: string) => Instant.safeParse(text).success;
  assert.ok(accepted("2028-02-29T23:59:59.999Z"));
  [
    "2027-02-29T00:00:00.000Z",
    "2027-02-30T00:00:00.000Z",
    "2027-13-01T00:00:00.000Z",
    "2027-01-01T24:00:00.000Z",
    "2027-01-01T00:60:00.000Z",
    "2027-01-01T00:00:00Z",
  ].forEach((text) => {
    assert.equal(accepted(text), false, text);
  });
});
