import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { exifOrientation } from "../src/exif.ts";
import { exifSegment, jpegHeader } from "./samples.ts";

const JFIF = Uint8Array.from([
  0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0,
]);

describe("exifOrientation", () => {
  test("reads the orientation in either byte order", () => {
    assert.equal(
      exifOrientation(jpegHeader(40, 30, [exifSegment(6, "MM")])),
      6,
    );
    assert.equal(
      exifOrientation(jpegHeader(40, 30, [exifSegment(8, "II")])),
      8,
    );
  });

  test("finds Exif after a JFIF segment", () => {
    assert.equal(
      exifOrientation(jpegHeader(40, 30, [JFIF, exifSegment(3)])),
      3,
    );
  });

  test("is upright without Exif, with a value out of range, or for bytes that are not a JPEG", () => {
    assert.equal(exifOrientation(jpegHeader(40, 30)), 1);
    assert.equal(exifOrientation(jpegHeader(40, 30, [exifSegment(9)])), 1);
    assert.equal(exifOrientation(new Uint8Array()), 1);
    assert.equal(
      exifOrientation(Uint8Array.of(0xff, 0xd8, 0xff, 0xe1, 0, 0)),
      1,
    );
    assert.equal(exifOrientation(Uint8Array.of(1, 2, 3, 4)), 1);
  });

  test("never reads past a truncated segment", () => {
    const whole = jpegHeader(40, 30, [exifSegment(6)]);
    const lengths = Array.from({ length: whole.length }, (_, length) => length);
    lengths.forEach((length) => {
      const orientation = exifOrientation(whole.subarray(0, length));
      assert.ok(orientation === 1 || orientation === 6);
    });
  });
});
