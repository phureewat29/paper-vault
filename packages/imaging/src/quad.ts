export type Point = readonly [number, number];

/** Four corners, clockwise on screen from the top left. */
export type Quad = readonly [Point, Point, Point, Point];

export const lengthOf = (a: Point, b: Point): number =>
  Math.hypot(b[0] - a[0], b[1] - a[1]);

/** The quad with its corners numbered from the one `by` places on. */
export const renumbered = (quad: Quad, by: number): Quad => {
  const corner = (index: number): Point => quad[(index + by) % 4] ?? quad[0];
  return [corner(0), corner(1), corner(2), corner(3)];
};

/** The farthest any corner of one quad is from its corner of another, however the corners are numbered, as a share of the first's diagonal. */
export const apart = (one: Quad, other: Quad): number =>
  Math.min(
    ...[0, 1, 2, 3].map((by) =>
      Math.max(
        ...renumbered(other, by).map((corner, index) =>
          lengthOf(corner, one[index] ?? corner),
        ),
      ),
    ),
  ) / lengthOf(one[0], one[2]);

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
