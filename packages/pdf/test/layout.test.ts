import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { Matrix, Orientation, Original } from "../src/layout.ts";
import {
  certificationArea,
  contentAbove,
  copyMatrices,
  copySize,
  orientationOfRotation,
  pointsOf,
  sheetsOf,
  tiltedOnto,
} from "../src/layout.ts";

type Point = readonly [number, number];

// Above a Footer whose QR code, version 13, stands 55.2 pt tall.
const CONTENT = contentAbove(73.2);

/** A point through `cm` operators written in this order: the last one written acts first. */
const through = (matrices: readonly Matrix[], point: Point): Point =>
  matrices.reduceRight<Point>(
    ([x, y], [a, b, c, d, e, f]) => [a * x + c * y + e, b * x + d * y + f],
    point,
  );

const box = { x: 100, y: 200, width: 40, height: 20 };
const corners = {
  topLeft: [box.x, box.y + box.height],
  topRight: [box.x + box.width, box.y + box.height],
  bottomLeft: [box.x, box.y],
  bottomRight: [box.x + box.width, box.y],
} as const;

/** Where the stored image's top-left corner, (0, 1) in the unit square, shows once upright. */
const storedTopLeftShowsAt: Record<Orientation, Point> = {
  1: corners.topLeft,
  2: corners.topRight,
  3: corners.bottomRight,
  4: corners.bottomLeft,
  5: corners.topLeft,
  6: corners.topRight,
  7: corners.bottomRight,
  8: corners.bottomLeft,
};

/** Where the stored top-right corner, (1, 1), shows: it tells a turn from a mirror. */
const storedTopRightShowsAt: Record<Orientation, Point> = {
  1: corners.topRight,
  2: corners.topLeft,
  3: corners.bottomLeft,
  4: corners.bottomRight,
  5: corners.bottomLeft,
  6: corners.bottomRight,
  7: corners.topRight,
  8: corners.topLeft,
};

describe("copyMatrices", () => {
  test("turns every EXIF orientation upright", () => {
    const orientations = [1, 2, 3, 4, 5, 6, 7, 8] as const;
    orientations.forEach((orientation) => {
      const matrices = copyMatrices(box, orientation);
      assert.deepEqual(
        through(matrices, [0, 1]),
        storedTopLeftShowsAt[orientation],
        `top-left, orientation ${orientation}`,
      );
      assert.deepEqual(
        through(matrices, [1, 1]),
        storedTopRightShowsAt[orientation],
        `top-right, orientation ${orientation}`,
      );
    });
  });
});

const side = (widthMm: number, heightMm: number): Original => ({
  size: { width: pointsOf(widthMm), height: pointsOf(heightMm) },
  real: true,
  shares: true,
});
const page = (width: number, height: number): Original => ({
  size: { width, height },
  real: true,
  shares: false,
});
const scan = (width: number, height: number): Original => ({
  size: { width, height },
  real: false,
  shares: false,
});
const CARD = side(85.6, 53.98);
const top = CONTENT.y + CONTENT.height;
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} is not ${expected}`);

describe("copySize", () => {
  test("keeps an original that fits at its real size", () => {
    const copy = copySize(CARD, CONTENT);
    near(copy.width, (85.6 * 72) / 25.4);
    near(copy.height, (53.98 * 72) / 25.4);
    assert.deepEqual(copySize(page(300, 400), CONTENT), {
      width: 300,
      height: 400,
    });
  });

  test("reduces an original larger than the content area until it fits", () => {
    const deed = copySize(side(240, 360), CONTENT);
    near(deed.height, CONTENT.height);
    near(deed.width / deed.height, 240 / 360);
    const sheet = copySize(page(595.28, 841.89), CONTENT);
    assert.ok(sheet.width <= CONTENT.width && sheet.height <= CONTENT.height);
    near(sheet.width / sheet.height, 595.28 / 841.89);
  });

  test("fills the content area with an original of unknown size", () => {
    assert.deepEqual(copySize(scan(1000, 500), CONTENT), {
      width: CONTENT.width,
      height: CONTENT.width / 2,
    });
    near(copySize(scan(30, 50), CONTENT).height, CONTENT.height);
  });
});

describe("sheetsOf", () => {
  test("puts the two sides of a card on one sheet, front above back", () => {
    const [sheet, ...more] = sheetsOf([CARD, CARD], CONTENT);
    assert.equal(more.length, 0);
    const [front, back] = sheet ?? [];
    assert.ok(front && back);
    near(front.box.y - (back.box.y + back.box.height), pointsOf(10));
    [front, back].forEach(({ box }) => {
      near(box.x + box.width / 2, CONTENT.x + CONTENT.width / 2);
      near(box.width, pointsOf(85.6));
    });
    near(
      (front.box.y + front.box.height + back.box.y) / 2,
      top - CONTENT.height / 3,
    );
  });

  test("sets one small original a third of the way down the sheet", () => {
    const [[copy] = []] = sheetsOf([CARD], CONTENT);
    assert.ok(copy);
    near(copy.box.y + copy.box.height / 2, top - CONTENT.height / 3);
  });

  test("hangs a tall stack from the top of the content area", () => {
    const pages = [side(175, 115), side(175, 115)];
    const [sheet, ...more] = sheetsOf(pages, CONTENT);
    assert.equal(more.length, 0);
    const [first, second] = sheet ?? [];
    assert.ok(first && second);
    near(first.box.y + first.box.height, top);
    assert.ok(second.box.y >= CONTENT.y);
  });

  test("gives a Side that does not fit under the last a sheet of its own", () => {
    const deed = side(240, 360);
    assert.deepEqual(
      sheetsOf([deed, deed], CONTENT).map((sheet) => sheet.length),
      [1, 1],
    );
    assert.deepEqual(
      sheetsOf([CARD, CARD, CARD, CARD, CARD], CONTENT).map(
        (sheet) => sheet.length,
      ),
      [4, 1],
    );
  });

  test("gives every page of a scan a sheet to itself", () => {
    const sheets = sheetsOf(
      [page(300, 200), page(300, 200), CARD, CARD],
      CONTENT,
    );
    assert.deepEqual(
      sheets.map((sheet) => sheet.length),
      [1, 1, 2],
    );
  });

  test("fits a copy as large as the content area to it, centred across", () => {
    const [[copy] = []] = sheetsOf([scan(210, 297)], CONTENT);
    assert.ok(copy);
    near(
      Math.max(
        copy.box.width / CONTENT.width,
        copy.box.height / CONTENT.height,
      ),
      1,
    );
    near(copy.box.x + copy.box.width / 2, CONTENT.x + CONTENT.width / 2);
    assert.ok(copy.box.y >= CONTENT.y - 1e-9);
    assert.ok(
      copy.box.y + copy.box.height <= CONTENT.y + CONTENT.height + 1e-9,
    );
  });

  test("keeps every copy inside the content area, in the order given", () => {
    const originals = [CARD, side(240, 360), scan(4000, 3000), page(842, 595)];
    const placed = sheetsOf(originals, CONTENT).flat();
    assert.deepEqual(
      placed.map((copy) => copy.original),
      originals,
    );
    placed.forEach(({ box }) => {
      assert.ok(box.x >= CONTENT.x - 1e-9 && box.y >= CONTENT.y - 1e-9);
      assert.ok(box.x + box.width <= CONTENT.x + CONTENT.width + 1e-9);
      assert.ok(box.y + box.height <= top + 1e-9);
    });
  });
});

describe("certificationArea", () => {
  const [[card] = []] = sheetsOf([CARD], CONTENT);
  const [[passport] = []] = sheetsOf([side(125, 88)], CONTENT);
  assert.ok(card && passport);

  test("is the copies themselves when none shows a face", () => {
    assert.deepEqual(certificationArea(card.box, undefined, CONTENT), card.box);
  });

  test("crosses the part away from a face on the right and runs out over the paper on the left", () => {
    const area = certificationArea(card.box, "right", CONTENT);
    assert.ok(area.x < card.box.x && area.x >= CONTENT.x);
    near(area.x + area.width, card.box.x + card.box.width * 0.55);
    assert.equal(area.y, card.box.y);
    assert.equal(area.height, card.box.height);
  });

  test("mirrors that for a face on the left, and stops at the content area", () => {
    const area = certificationArea(passport.box, "left", CONTENT);
    near(area.x, passport.box.x + passport.box.width * 0.45);
    near(area.x + area.width, CONTENT.x + CONTENT.width);
  });
});

describe("orientationOfRotation", () => {
  test("reads /Rotate as a clockwise turn", () => {
    assert.equal(orientationOfRotation(0), 1);
    assert.equal(orientationOfRotation(90), 6);
    assert.equal(orientationOfRotation(180), 3);
    assert.equal(orientationOfRotation(270), 8);
    assert.equal(orientationOfRotation(-90), 8);
    assert.equal(orientationOfRotation(450), 6);
    assert.equal(orientationOfRotation(45), 1);
  });
});

describe("tiltedOnto", () => {
  const corners = (width: number, height: number): readonly Point[] => [
    [-width / 2, -height / 2],
    [width / 2, -height / 2],
    [-width / 2, height / 2],
    [width / 2, height / 2],
  ];

  test("tilts the overlay upward to the right and centres it on the copy", () => {
    const [a, b, c, d, e, f] = tiltedOnto(
      { width: 100, height: 40 },
      box,
      CONTENT,
    );
    assert.ok(b > 0 && c < 0, "turned anticlockwise");
    assert.equal(a, d);
    assert.deepEqual([e, f], [120, 210]);
    const degrees = (Math.atan2(b, a) * 180) / Math.PI;
    assert.ok(degrees >= 15 && degrees <= 20, `${degrees}°`);
  });

  test("shrinks an overlay too big for the page into the content area", () => {
    const block = { width: 2000, height: 900 };
    const matrix = tiltedOnto(block, CONTENT, CONTENT);
    corners(block.width, block.height)
      .map((corner) => through([matrix], corner))
      .forEach(([x, y]) => {
        assert.ok(
          x >= CONTENT.x - 1e-9 && x <= CONTENT.x + CONTENT.width + 1e-9,
        );
        assert.ok(
          y >= CONTENT.y - 1e-9 && y <= CONTENT.y + CONTENT.height + 1e-9,
        );
      });
  });

  test("narrows the overlay to the area it lies on, and no further than stays readable", () => {
    const block = { width: 400, height: 200 };
    const tilted = 400 * 0.951057 + 200 * 0.309017;
    const [wide] = tiltedOnto(block, { ...box, width: 300 }, CONTENT);
    const [narrow] = tiltedOnto(block, box, CONTENT);
    near(wide / 0.951057, 300 / tilted);
    near(narrow / 0.951057, 200 / tilted);
  });

  test("moves the overlay only as far as keeps it inside the content area", () => {
    const block = { width: 300, height: 100 };
    const corner = { x: CONTENT.x, y: top - 10, width: 10, height: 10 };
    corners(block.width, block.height)
      .map((point) => through([tiltedOnto(block, corner, CONTENT)], point))
      .forEach(([x, y]) => {
        assert.ok(x >= CONTENT.x - 1e-9 && y <= top + 1e-9);
      });
  });
});
