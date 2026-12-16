import type { Labels, Mask, Plane } from "./pixels.ts";
import type { Raster } from "./raster.ts";
import { areas, close, dilate, erode, label, otsu, smooth } from "./pixels.ts";
import { channelOf } from "./raster.ts";

/**
 * Finds the ink of a handwritten signature in a photo of paper:
 * 1. Estimates the paper in each channel with a closing wider than any
 *    stroke, which erases ink but keeps the edges of shadows and the table.
 * 2. Reads the channel the ink is darkest in against that paper: red for
 *    blue and black ink, where red stamps and light blue rules fade.
 * 3. Splits ink from the rest at Otsu's threshold, with the faint-ink cut
 *    set by the paper's own noise, and keeps faint ink only where it joins
 *    strong ink, as ink under glare does.
 * 4. Keeps pixels of the signature's own colour, judged by its lean: how a
 *    pixel's darkening of the paper splits between red, green and blue.
 *    Light and shadow do not change the lean, nor does mixing with the
 *    paper at a stroke's edge; black print and a red stamp lean otherwise.
 * 5. Takes out printed rules and box edges: straight lines thinner than
 *    the pen, or three or more parallel ones. A pixel on a rule stays where
 *    ink runs across it further than the rule is thick.
 * 6. Bridges the gaps a stamp leaves where it crosses the ink, through
 *    dark pixels only, and drops specks.
 * Black pen on black print, or a stamp of the ink's own colour, has no
 * difference to go by: the Operator's preview is the check for those.
 */

/** Paper darker than this share of its own brightness is ink, however faint. */
const FAINTEST = 0.86;
/** A rule runs at least this share of the photo across. */
const RULE_SHARE = 0.2;
/** Rules are found within 8° of level and of plumb, in half degrees. */
const RULE_ANGLES = Array.from(
  { length: 33 },
  (_, i) => ((i - 16) * 0.5 * Math.PI) / 180,
);
const MAX_RULE_HALF = 8;
/** A part smaller than this share of the largest is a speck. */
const SPECK_SHARE = 0.0025;
/** Parts at least this share of the largest make up the signature's body. */
const BODY_SHARE = 0.04;

type Lean = readonly [Float32Array, Float32Array, Float32Array];
type Planes = readonly [Plane, Plane, Plane];

type Line = {
  readonly horizontal: boolean;
  readonly slope: number;
  readonly offset: number;
  readonly count: number;
  /** How far from the line its pixels reach. */
  readonly half: number;
  readonly thickness: number;
};

const maskOf = (
  plane: Plane,
  on: (value: number, pixel: number) => boolean,
): Mask => ({
  width: plane.width,
  height: plane.height,
  on: Uint8Array.from(plane.values, (value, pixel) =>
    on(value, pixel) ? 1 : 0,
  ),
});

const pixelsOn = (on: Uint8Array): Int32Array => {
  const pixels = new Int32Array(on.reduce((sum, value) => sum + value, 0));
  let next = 0;
  // hot path: every pixel of a 1600 x 1000 mask.
  for (let pixel = 0; pixel < on.length; pixel += 1) {
    if (on[pixel] !== 1) continue;
    pixels[next] = pixel;
    next += 1;
  }
  return pixels;
};

/** The channel the ink is darkest in against the paper: red unless the ink barely shows there, as red ink does. */
const inkChannel = (colours: Planes, papers: Planes): number => {
  const luma = (planes: Planes, pixel: number) =>
    0.299 * (planes[0].values[pixel] ?? 1) +
    0.587 * (planes[1].values[pixel] ?? 1) +
    0.114 * (planes[2].values[pixel] ?? 1);
  const dark = Array.from(colours[0].values.keys()).filter(
    (pixel) => luma(colours, pixel) < 0.6 * luma(papers, pixel),
  );
  const contrast = (channel: number) => {
    const ink = dark.reduce(
      (s, pixel) => s + (colours[channel]?.values[pixel] ?? 0),
      0,
    );
    const paper = dark.reduce(
      (s, pixel) => s + Math.max(papers[channel]?.values[pixel] ?? 1, 0.05),
      0,
    );
    return dark.length === 0 ? 0 : 1 - ink / paper;
  };
  const contrasts = [contrast(0), contrast(1), contrast(2)];
  return (contrasts[0] ?? 0) >= 0.35
    ? 0
    : contrasts.indexOf(Math.max(...contrasts));
};

/** Each pixel's lean: its darkening of the paper per channel, less the even split grey has, over its mean darkening. */
const leanOf = (colours: Planes, papers: Planes): Lean => {
  const [red, green, blue] = colours.map(
    (colour, channel) =>
      smooth({
        ...colour,
        values: Float32Array.from(
          colour.values,
          (value, pixel) => (papers[channel]?.values[pixel] ?? 1) - value,
        ),
      }).values,
  );
  const mean = Float32Array.from(
    colours[0].values,
    (_, pixel) =>
      ((red?.[pixel] ?? 0) + (green?.[pixel] ?? 0) + (blue?.[pixel] ?? 0)) / 3,
  );
  const lean = (darkening: Float32Array | undefined) =>
    Float32Array.from(
      mean,
      (m, pixel) => ((darkening?.[pixel] ?? 0) - m) / Math.max(m, 0.02),
    );
  return [lean(red), lean(green), lean(blue)];
};

const peaksOf = (
  bins: Int32Array,
  least: number,
  margin: number,
  horizontal: boolean,
  slope: number,
): readonly Line[] =>
  Array.from(bins.keys())
    .filter((bin) => {
      const count = bins[bin] ?? 0;
      return (
        count >= least &&
        count >= (bins[bin - 1] ?? 0) &&
        count >= (bins[bin + 1] ?? 0)
      );
    })
    .map((bin) => {
      const count = bins[bin] ?? 0;
      const reach = (step: number) => {
        const end = Array.from(
          { length: MAX_RULE_HALF },
          (_, i) => bins[bin + step * (i + 1)] ?? 0,
        ).findIndex((next) => next < count * 0.4);
        return end < 0 ? MAX_RULE_HALF : end;
      };
      const [above, below] = [reach(-1), reach(1)];
      return {
        horizontal,
        slope,
        offset: bin - margin,
        count,
        half: Math.max(above, below) + 1,
        thickness: above + below + 1,
      };
    });

/** Straight lines within 8° of level or plumb that hold at least RULE_SHARE of the photo's width or height in ink. */
const linesOf = ({ width, height, on }: Mask): readonly Line[] => {
  const inked = pixelsOn(on);
  const found = [true, false].flatMap((horizontal) => {
    const length = horizontal ? width : height;
    const span = horizontal ? height : width;
    const margin = Math.ceil(length * Math.tan(-(RULE_ANGLES[0] ?? 0)));
    return RULE_ANGLES.flatMap((angle) => {
      const slope = Math.tan(angle);
      const bins = new Int32Array(span + 2 * margin + 1);
      // hot path: every ink pixel, for each of 66 directions.
      for (const pixel of inked) {
        const x = pixel % width;
        const y = (pixel - x) / width;
        const bin =
          Math.round(horizontal ? y - x * slope : x - y * slope) + margin;
        bins[bin] = (bins[bin] ?? 0) + 1;
      }
      return peaksOf(bins, RULE_SHARE * length, margin, horizontal, slope);
    });
  });
  return found
    .toSorted((a, b) => b.count - a.count)
    .reduce<readonly Line[]>(
      (kept, line) =>
        kept.some(
          (other) =>
            other.horizontal === line.horizontal &&
            Math.abs(other.offset - line.offset) <= other.half + line.half + 2,
        )
          ? kept
          : [...kept, line],
      [],
    );
};

const onLine = (line: Line, x: number, y: number): boolean =>
  line.horizontal
    ? Math.abs(y - x * line.slope - line.offset) <= line.half
    : Math.abs(x - y * line.slope - line.offset) <= line.half;

/** How many ink pixels in a row run from (x, y) along (dx, dy) and back, the pixel itself included, up to `limit` each way. */
const runThrough = (
  { width, height, on }: Mask,
  x: number,
  y: number,
  dx: number,
  dy: number,
  limit: number,
): number => {
  const reach = (sign: number) => {
    const end = Array.from({ length: limit }, (_, i) => i + 1).findIndex(
      (step) => {
        const nx = x + sign * dx * step;
        const ny = y + sign * dy * step;
        return (
          nx < 0 ||
          ny < 0 ||
          nx >= width ||
          ny >= height ||
          on[ny * width + nx] !== 1
        );
      },
    );
    return end < 0 ? limit : end;
  };
  return reach(1) + reach(-1) + 1;
};

/** The usual width of the pen: the median of the shorter of each sampled ink pixel's two runs, off every line. */
const penWidthOf = (mask: Mask, lines: readonly Line[]): number => {
  const sampled = Array.from(pixelsOn(mask.on))
    .filter(
      (pixel, index) =>
        index % 7 === 0 &&
        !lines.some((line) =>
          onLine(line, pixel % mask.width, Math.floor(pixel / mask.width)),
        ),
    )
    .map((pixel) => {
      const x = pixel % mask.width;
      const y = Math.floor(pixel / mask.width);
      return Math.min(
        runThrough(mask, x, y, 1, 0, 40),
        runThrough(mask, x, y, 0, 1, 40),
      );
    })
    .toSorted((a, b) => a - b);
  return sampled[Math.floor(sampled.length / 2)] ?? 0;
};

/** Printed lines: thinner than the pen, or one of three or more parallel lines alike, as rules and grids come. */
const rulesOf = (lines: readonly Line[], penWidth: number): readonly Line[] =>
  lines.filter(
    (line) =>
      line.thickness <= penWidth * 0.75 ||
      lines.filter(
        (other) =>
          other.horizontal === line.horizontal &&
          Math.abs(Math.atan(other.slope) - Math.atan(line.slope)) <= 0.02 &&
          Math.abs(other.thickness - line.thickness) <=
            Math.max(1, line.thickness * 0.4),
      ).length >= 3,
  );

/** Takes out the pixels of each rule, except where ink runs across it further than it is thick. */
const withoutRules = (mask: Mask, rules: readonly Line[]): Mask => ({
  ...mask,
  on: Uint8Array.from(mask.on, (value, pixel) => {
    const x = pixel % mask.width;
    const y = (pixel - x) / mask.width;
    const rule =
      value === 1 ? rules.find((line) => onLine(line, x, y)) : undefined;
    const crossed =
      rule !== undefined &&
      runThrough(
        mask,
        x,
        y,
        rule.horizontal ? 0 : 1,
        rule.horizontal ? 1 : 0,
        rule.thickness + 4,
      ) >=
        rule.thickness + 3;
    return value === 1 && (rule === undefined || crossed) ? 1 : 0;
  }),
});

const unruled = (
  mask: Mask,
): { readonly mask: Mask; readonly penWidth: number } => {
  const lines = linesOf(mask);
  const penWidth = penWidthOf(mask, lines);
  return { mask: withoutRules(mask, rulesOf(lines, penWidth)), penWidth };
};

/** The components of `weak` that hold a pixel of `strong`. */
const joined = (weak: Mask, strong: Uint8Array): Mask => {
  const { labels, count } = label(weak);
  const held = new Uint8Array(count + 1);
  labels.forEach((at, pixel) => {
    held[at] = (held[at] ?? 0) | (strong[pixel] ?? 0);
  });
  return {
    ...weak,
    on: Uint8Array.from(labels, (at) => (at > 0 ? (held[at] ?? 0) : 0)),
  };
};

/** The labels whose area is at least `share` of the largest, and at least `least`. */
const largeLabels = (
  parts: Labels,
  share: number,
  least: number,
): ReadonlySet<number> => {
  const area = areas(parts);
  const largest = Math.max(0, ...area.subarray(1));
  return new Set(
    Array.from({ length: parts.count }, (_, i) => i + 1).filter(
      (at) => (area[at] ?? 0) >= Math.max(least, largest * share),
    ),
  );
};

/** The lean of the signature's ink: the mean lean, weighted by darkness, over the strong pixels of its body. */
const inkLean = (
  strong: Mask,
  lean: Lean,
  level: Float32Array,
): readonly [number, number, number] => {
  const parts = label(strong);
  const body = largeLabels(parts, BODY_SHARE, 1);
  const pixels = Array.from(parts.labels.keys()).filter((pixel) =>
    body.has(parts.labels[pixel] ?? 0),
  );
  const weight = (pixel: number) => 1 - (level[pixel] ?? 1);
  const total = pixels.reduce((s, pixel) => s + weight(pixel), 0);
  const mean = (channel: Float32Array) =>
    total === 0
      ? 0
      : pixels.reduce(
          (s, pixel) => s + (channel[pixel] ?? 0) * weight(pixel),
          0,
        ) / total;
  return [mean(lean[0]), mean(lean[1]), mean(lean[2])];
};

/** The median and the spread (the median absolute deviation, scaled to a standard deviation) of a plane. */
const noiseOf = (
  values: Float32Array,
): { readonly median: number; readonly spread: number } => {
  const middle = Math.floor(values.length / 2);
  const median = values.toSorted()[middle] ?? 1;
  const deviation =
    Float32Array.from(values, (value) => Math.abs(value - median)).sort()[
      middle
    ] ?? 0;
  return { median, spread: deviation * 1.4826 };
};

export const inkOf = (raster: Raster): Mask => {
  const window =
    Math.max(9, Math.round(Math.max(raster.width, raster.height) / 50)) | 1;
  const colours: Planes = [
    channelOf(raster, 0),
    channelOf(raster, 1),
    channelOf(raster, 2),
  ];
  const papers: Planes = [
    close(colours[0], window),
    close(colours[1], window),
    close(colours[2], window),
  ];
  const chosen = inkChannel(colours, papers);
  const colour = colours[chosen] ?? colours[0];
  const paper = papers[chosen] ?? papers[0];
  const level = smooth({
    ...colour,
    values: Float32Array.from(colour.values, (value, pixel) =>
      Math.min(1, value / Math.max(paper.values[pixel] ?? 1, 0.05)),
    ),
  });
  const { median, spread } = noiseOf(level.values);
  const faintest = Math.min(FAINTEST, median - 4 * spread);
  const { threshold, gap } = otsu(
    level.values.filter((value) => value < faintest),
  );
  // Two classes far apart are ink and shading; one class alone is all ink, as faint ink makes.
  const darkest = gap >= 0.2 ? threshold : faintest;
  const dark = maskOf(level, (value) => value < darkest);
  const lean = leanOf(colours, papers);
  // Learnt once the rules are out, because dark rules can outweigh the signature.
  const ink = inkLean(unruled(dark).mask, lean, level.values);
  const reach = Math.max(0.2, 0.5 * Math.hypot(...ink));
  const distance = (pixel: number) =>
    Math.hypot(
      (lean[0][pixel] ?? 0) - ink[0],
      (lean[1][pixel] ?? 0) - ink[1],
      (lean[2][pixel] ?? 0) - ink[2],
    );
  const weak = maskOf(
    level,
    (value, pixel) => value < faintest && distance(pixel) <= reach,
  );
  // Strong ink may stray further: where a stamp or print crosses it, the colours mix.
  const strong = Uint8Array.from(dark.on, (value, pixel) =>
    value === 1 && distance(pixel) <= reach * 1.5 ? 1 : 0,
  );
  const { mask: kept, penWidth } = unruled(joined(weak, strong));
  const span = Math.max(3, 2 * penWidth + 1) | 1;
  const closed = erode(
    dilate({ ...kept, values: Float32Array.from(kept.on) }, span),
    span,
  );
  const bridged: Mask = {
    ...kept,
    on: Uint8Array.from(kept.on, (value, pixel) =>
      value === 1 || ((closed.values[pixel] ?? 0) === 1 && dark.on[pixel] === 1)
        ? 1
        : 0,
    ),
  };
  const parts = label(bridged);
  const signature = largeLabels(parts, SPECK_SHARE, 4);
  return {
    ...bridged,
    on: Uint8Array.from(parts.labels, (at) => (signature.has(at) ? 1 : 0)),
  };
};
