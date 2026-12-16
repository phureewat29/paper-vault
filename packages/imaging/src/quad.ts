export type Point = readonly [number, number];

/** Four corners, clockwise on screen from the top left. */
export type Quad = readonly [Point, Point, Point, Point];

const cross = (o: Point, a: Point, b: Point): number =>
  (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** Andrew's monotone chain: the convex hull, clockwise on screen (y down). */
export const hullOf = (points: readonly Point[]): readonly Point[] => {
  const half = (sorted: readonly Point[]): Point[] => {
    const chain: Point[] = [];
    // hot path: two boundary points a row and a column of a 1024 px picture, for each candidate shape.
    for (const point of sorted) {
      // hot path: the same chain, popping points that do not turn the right way.
      while (
        chain.length >= 2 &&
        cross(chain.at(-2) ?? point, chain.at(-1) ?? point, point) <= 0
      )
        chain.pop();
      chain.push(point);
    }
    return chain.slice(0, -1);
  };
  const sorted = points.toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
  return [...half(sorted), ...half(sorted.toReversed())];
};

export const areaOf = (polygon: readonly Point[]): number =>
  Math.abs(
    polygon.reduce((sum, [x, y], index) => {
      const [nx, ny] = polygon[(index + 1) % polygon.length] ?? [x, y];
      return sum + x * ny - nx * y;
    }, 0),
  ) / 2;

/** A straight stretch of a hull: consecutive edges within SAME_WAY of its first. */
export type Run = {
  readonly from: Point;
  readonly to: Point;
  readonly angle: number;
};

const SAME_WAY = (8 * Math.PI) / 180;

const turnBetween = (a: number, b: number): number => {
  const turn = Math.abs(a - b) % (2 * Math.PI);
  return turn > Math.PI ? 2 * Math.PI - turn : turn;
};

/**
 * The hull's straight stretches in order, starting after its sharpest turn
 * so that no stretch wraps around the start. A rounded corner falls apart
 * into short stretches, which leaves the sides whole.
 */
export const runsOf = (hull: readonly Point[]): readonly Run[] => {
  const n = hull.length;
  const at = (i: number): Point => hull[((i % n) + n) % n] ?? [0, 0];
  const angle = (i: number) => {
    const [a, b] = [at(i), at(i + 1)];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  };
  const start = Array.from(hull.keys()).reduce(
    (best, i) =>
      turnBetween(angle(i - 1), angle(i)) >
      turnBetween(angle(best - 1), angle(best))
        ? i
        : best,
    0,
  );
  return Array.from(hull.keys(), (k) => start + k).reduce<readonly Run[]>(
    (runs, i) => {
      const last = runs.at(-1);
      return last !== undefined && turnBetween(last.angle, angle(i)) < SAME_WAY
        ? [...runs.slice(0, -1), { ...last, to: at(i + 1) }]
        : [...runs, { from: at(i), to: at(i + 1), angle: angle(i) }];
    },
    [],
  );
};

/** Clockwise on screen from the corner nearest the top left of the picture. */
export const ordered = (corners: readonly Point[]): Quad | undefined => {
  const cx = corners.reduce((sum, [x]) => sum + x, 0) / corners.length;
  const cy = corners.reduce((sum, [, y]) => sum + y, 0) / corners.length;
  const clockwise = corners.toSorted(
    (a, b) =>
      Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx),
  );
  const start = clockwise.reduce(
    (best, [x, y], index) =>
      x + y <
      (clockwise[best]?.[0] ?? Infinity) + (clockwise[best]?.[1] ?? Infinity)
        ? index
        : best,
    0,
  );
  const [a, b, c, d] = [0, 1, 2, 3].map(
    (step) => clockwise[(start + step) % clockwise.length],
  );
  return a && b && c && d && corners.length === 4 ? [a, b, c, d] : undefined;
};

type Line = { readonly point: Point; readonly direction: Point };

/** The total-least-squares line through points: their centroid and main direction. */
export const fitLine = (points: readonly Point[]): Line => {
  const n = points.length;
  const mx = points.reduce((sum, [x]) => sum + x, 0) / n;
  const my = points.reduce((sum, [, y]) => sum + y, 0) / n;
  const sxx = points.reduce((sum, [x]) => sum + (x - mx) ** 2, 0);
  const syy = points.reduce((sum, [, y]) => sum + (y - my) ** 2, 0);
  const sxy = points.reduce((sum, [x, y]) => sum + (x - mx) * (y - my), 0);
  const angle = Math.atan2(2 * sxy, sxx - syy) / 2;
  return { point: [mx, my], direction: [Math.cos(angle), Math.sin(angle)] };
};

export const meet = (a: Line, b: Line): Point | undefined => {
  const det = a.direction[0] * b.direction[1] - a.direction[1] * b.direction[0];
  const dx = b.point[0] - a.point[0];
  const dy = b.point[1] - a.point[1];
  const t = (dx * b.direction[1] - dy * b.direction[0]) / det;
  return Math.abs(det) < 1e-9
    ? undefined
    : [a.point[0] + t * a.direction[0], a.point[1] + t * a.direction[1]];
};

export const lengthOf = (a: Point, b: Point): number =>
  Math.hypot(b[0] - a[0], b[1] - a[1]);

/** Each corner's angle inside the quad, in degrees. */
export const anglesOf = (quad: Quad): readonly number[] =>
  quad.map((corner, index) => {
    const before = quad[(index + 3) % 4] ?? corner;
    const after = quad[(index + 1) % 4] ?? corner;
    const a = Math.atan2(before[1] - corner[1], before[0] - corner[0]);
    const b = Math.atan2(after[1] - corner[1], after[0] - corner[0]);
    const turn = Math.abs(a - b) * (180 / Math.PI);
    return turn > 180 ? 360 - turn : turn;
  });

/**
 * The width over the height of the rectangle a quad shows, by Zhang and He
 * (2007), with the focal length found from the quad and the principal
 * point at the picture's centre. With too little perspective to find a
 * focal length, it is the ratio of the mean opposite edges.
 */
export const proportionsOf = (
  quad: Quad,
  centre: Point,
  longEdge: number,
): number => {
  const [tl, tr, br, bl] = quad;
  const h = ([x, y]: Point) => [x, y, 1] as const;
  const [m1, m2, m3, m4] = [h(tl), h(tr), h(bl), h(br)];
  const cross3 = (a: readonly number[], b: readonly number[]) => [
    (a[1] ?? 0) * (b[2] ?? 0) - (a[2] ?? 0) * (b[1] ?? 0),
    (a[2] ?? 0) * (b[0] ?? 0) - (a[0] ?? 0) * (b[2] ?? 0),
    (a[0] ?? 0) * (b[1] ?? 0) - (a[1] ?? 0) * (b[0] ?? 0),
  ];
  const dot = (a: readonly number[], b: readonly number[]) =>
    a.reduce((sum, value, i) => sum + value * (b[i] ?? 0), 0);
  const k2 = dot(cross3(m1, m4), m3) / dot(cross3(m2, m4), m3);
  const k3 = dot(cross3(m1, m4), m2) / dot(cross3(m3, m4), m2);
  const n2 = m2.map((value, i) => k2 * value - (m1[i] ?? 0));
  const n3 = m3.map((value, i) => k3 * value - (m1[i] ?? 0));
  const [u0, v0] = centre;
  const [a1 = 0, a2 = 0, a3 = 0] = n2;
  const [b1 = 0, b2 = 0, b3 = 0] = n3;
  const f2 =
    -(
      a1 * b1 -
      (a1 * b3 + a3 * b1) * u0 +
      a3 * b3 * u0 * u0 +
      (a2 * b2 - (a2 * b3 + a3 * b2) * v0 + a3 * b3 * v0 * v0)
    ) /
    (a3 * b3);
  const focal = Math.sqrt(f2);
  const plausible =
    Number.isFinite(focal) && focal > 0.25 * longEdge && focal < 6 * longEdge;
  const norm = (n: readonly number[]) => {
    const [x = 0, y = 0, z = 0] = n;
    return ((x - u0 * z) ** 2 + (y - v0 * z) ** 2) / f2 + z * z;
  };
  const affine =
    (lengthOf(tl, tr) + lengthOf(bl, br)) /
    (lengthOf(tl, bl) + lengthOf(tr, br));
  return plausible ? Math.sqrt(norm(n2) / norm(n3)) : affine;
};

export const rectangle = (width: number, height: number): Quad => [
  [0, 0],
  [width, 0],
  [width, height],
  [0, height],
];

/** The homography taking each corner of `from` to the same corner of `to`, as the eight entries of its matrix after h33 = 1. */
export const homographyOf = (from: Quad, to: Quad): readonly number[] => {
  const rows = to.flatMap(([x, y], i) => {
    const [u, v] = from[i] ?? [0, 0];
    return [
      [u, v, 1, 0, 0, 0, -u * x, -v * x, x],
      [0, 0, 0, u, v, 1, -u * y, -v * y, y],
    ];
  });
  // Gauss–Jordan with partial pivoting on the 8 × 9 system.
  const solved = Array.from({ length: 8 }, (_, i) => i).reduce<
    readonly (readonly number[])[]
  >((matrix, column) => {
    const pivot = matrix.reduce(
      (best, row, index) =>
        index >= column &&
        Math.abs(row[column] ?? 0) > Math.abs(matrix[best]?.[column] ?? 0)
          ? index
          : best,
      column,
    );
    const swaps = new Map([
      [column, pivot],
      [pivot, column],
    ]);
    const swapped = matrix.map(
      (row, index) => matrix[swaps.get(index) ?? index] ?? row,
    );
    const lead = swapped[column] ?? [];
    return swapped.map((row, index) =>
      index === column
        ? row
        : row.map(
            (value, k) =>
              value -
              ((row[column] ?? 0) / (lead[column] ?? 1)) * (lead[k] ?? 0),
          ),
    );
  }, rows);
  return solved.map((row, i) => (row[8] ?? 0) / (row[i] ?? 1));
};
