import assert from "node:assert/strict";
import { test } from "node:test";
import { range } from "es-toolkit";

import { dilate, erode } from "../src/pixels.ts";

test("a sliding window holds only the pixels in it, at the picture's edges too", () => {
  const SIZE = 9;
  const height = 3;
  range(1, 45).forEach((width) => {
    const values = Float32Array.from(
      { length: width * height },
      (_, pixel) => ((pixel * 37) % 101) / 101,
    );
    const within = (pixel: number) => {
      const x = pixel % width;
      const near = range(
        Math.max(0, x - Math.floor(SIZE / 2)),
        Math.min(width, x + Math.floor(SIZE / 2) + 1),
      );
      return range(height).flatMap((y) =>
        near.map((column) => values[y * width + column] ?? 0),
      );
    };
    const plane = { width, height, values };
    const each = (pick: (...values: number[]) => number) =>
      values.map((_, pixel) => pick(...within(pixel)));
    assert.deepEqual(dilate(plane, SIZE).values, each(Math.max));
    assert.deepEqual(erode(plane, SIZE).values, each(Math.min));
  });
});
