/** One value per pixel, row after row. */
export type Plane = {
  readonly width: number;
  readonly height: number;
  readonly values: Float32Array;
};

/** On (1) or off (0) per pixel, row after row. */
export type Mask = {
  readonly width: number;
  readonly height: number;
  readonly on: Uint8Array;
};

export const maskOf = (
  plane: Plane,
  on: (value: number, pixel: number) => boolean,
): Mask => ({
  width: plane.width,
  height: plane.height,
  on: Uint8Array.from(plane.values, (value, pixel) =>
    on(value, pixel) ? 1 : 0,
  ),
});

type Pick = (a: number, b: number) => number;

/** Slides a window of `size` along `lines` lines of `length` pixels, `step` apart within a line and `stride` apart between lines. */
const slideLines = (
  source: Float32Array,
  lines: number,
  length: number,
  stride: number,
  step: number,
  size: number,
  pick: Pick,
): Float32Array => {
  const out = new Float32Array(source.length);
  const half = Math.floor(size / 2);
  const prefix = new Float32Array(length);
  const suffix = new Float32Array(length);
  // hot path: van Herk and Gil-Werman, three passes over each line of a 1600 x 1000 photo whatever the window.
  for (let line = 0; line < lines; line += 1) {
    const base = line * stride;
    // hot path: the same filter, prefix maxima per block.
    for (let i = 0; i < length; i += 1) {
      const value = source[base + i * step] ?? 0;
      prefix[i] = i % size === 0 ? value : pick(prefix[i - 1] ?? 0, value);
    }
    // hot path: the same filter, suffix maxima per block.
    for (let i = length - 1; i >= 0; i -= 1) {
      const value = source[base + i * step] ?? 0;
      const blockEnd = i % size === size - 1 || i === length - 1;
      suffix[i] = blockEnd ? value : pick(suffix[i + 1] ?? 0, value);
    }
    // hot path: the same filter, one window per pixel.
    for (let i = 0; i < length; i += 1) {
      const from = Math.max(0, i - half);
      const to = Math.min(length - 1, i + half);
      // Within one block, the picture's edge has cut the window: suffix and prefix each reach past it on one side.
      const spans = Math.floor(from / size) !== Math.floor(to / size);
      const cut = (from === 0 ? prefix[to] : suffix[from]) ?? 0;
      out[base + i * step] = spans
        ? pick(suffix[from] ?? 0, prefix[to] ?? 0)
        : cut;
    }
  }
  return out;
};

/** The largest or smallest value in a `size` × `size` window around each pixel. */
const slide = (plane: Plane, size: number, pick: Pick): Plane => {
  const { width, height } = plane;
  const rows = slideLines(plane.values, height, width, width, 1, size, pick);
  return {
    width,
    height,
    values: slideLines(rows, width, height, 1, width, size, pick),
  };
};

export const dilate = (plane: Plane, size: number): Plane =>
  slide(plane, size, Math.max);

export const erode = (plane: Plane, size: number): Plane =>
  slide(plane, size, Math.min);

/** Dilation then erosion: removes dark detail narrower than the window, keeps edges wider than it. */
export const close = (plane: Plane, size: number): Plane =>
  erode(dilate(plane, size), size);

/** The mean over each 3 × 3 neighbourhood, edges repeated. */
export const smooth = ({ width, height, values }: Plane): Plane => {
  const across = new Float32Array(values.length);
  const out = new Float32Array(values.length);
  // hot path: a separable box mean over every pixel of a 1600 x 1000 photo, across.
  for (let y = 0; y < height; y += 1) {
    // hot path: the same mean, one row.
    for (let x = 0; x < width; x += 1) {
      const at = y * width + x;
      const left = values[x > 0 ? at - 1 : at] ?? 0;
      const right = values[x < width - 1 ? at + 1 : at] ?? 0;
      across[at] = left + (values[at] ?? 0) + right;
    }
  }
  // hot path: the same mean, down.
  for (let y = 0; y < height; y += 1) {
    // hot path: the same mean, one row.
    for (let x = 0; x < width; x += 1) {
      const at = y * width + x;
      const up = across[y > 0 ? at - width : at] ?? 0;
      const down = across[y < height - 1 ? at + width : at] ?? 0;
      out[at] = (up + (across[at] ?? 0) + down) / 9;
    }
  }
  return { width, height, values: out };
};

/** Otsu's threshold over values in [0, 1], and how far apart the means of the two classes are. */
export const otsu = (
  values: Float32Array,
): { readonly threshold: number; readonly gap: number } => {
  const bins = new Float64Array(256);
  values.forEach((value) => {
    const bin = Math.min(255, Math.max(0, Math.floor(value * 256)));
    bins[bin] = (bins[bin] ?? 0) + 1;
  });
  const total = values.length;
  const sum = bins.reduce((s, count, bin) => s + count * bin, 0);
  const best = bins.reduce(
    (acc, count, bin) => {
      const below = acc.below + count;
      const belowSum = acc.belowSum + count * bin;
      const above = total - below;
      const meanBelow = below === 0 ? 0 : belowSum / below;
      const meanAbove = above === 0 ? 0 : (sum - belowSum) / above;
      const between = below * above * (meanBelow - meanAbove) ** 2;
      const better = between > acc.between && below > 0 && above > 0;
      return {
        below,
        belowSum,
        between: better ? between : acc.between,
        threshold: better ? (bin + 1) / 256 : acc.threshold,
        gap: better ? (meanAbove - meanBelow) / 256 : acc.gap,
      };
    },
    { below: 0, belowSum: 0, between: 0, threshold: 1, gap: 0 },
  );
  return { threshold: best.threshold, gap: best.gap };
};

const NEIGHBOURS = [-1, 0, 1].flatMap((dy) =>
  [-1, 0, 1].map((dx) => [dx, dy] as const),
);

export type Labels = { readonly labels: Int32Array; readonly count: number };

/** Labels the 8-connected components of a mask, from 1; 0 is off. */
export const label = ({ width, height, on }: Mask): Labels => {
  const labels = new Int32Array(width * height);
  const stack = new Int32Array(width * height);
  let count = 0;
  // hot path: a flood fill over every pixel of a 1600 x 1000 mask.
  for (let start = 0; start < on.length; start += 1) {
    if (on[start] !== 1 || labels[start] !== 0) continue;
    count += 1;
    labels[start] = count;
    stack[0] = start;
    let size = 1;
    // hot path: the same fill, one component.
    while (size > 0) {
      size -= 1;
      const pixel = stack[size] ?? 0;
      const x = pixel % width;
      const y = (pixel - x) / width;
      // hot path: the same fill, eight neighbours.
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = x + dx;
        const ny = y + dy;
        const next = ny * width + nx;
        const open =
          nx >= 0 &&
          ny >= 0 &&
          nx < width &&
          ny < height &&
          on[next] === 1 &&
          labels[next] === 0;
        if (!open) continue;
        labels[next] = count;
        stack[size] = next;
        size += 1;
      }
    }
  }
  return { labels, count };
};

/** How many pixels each label holds, by label. */
export const areas = ({ labels, count }: Labels): Int32Array => {
  const area = new Int32Array(count + 1);
  labels.forEach((at) => {
    area[at] = (area[at] ?? 0) + 1;
  });
  return area;
};
