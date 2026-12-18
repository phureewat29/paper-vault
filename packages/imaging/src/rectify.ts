import sharp from "sharp";

import type { Labels, Mask, Plane } from "./pixels.ts";
import type { Point, Quad } from "./quad.ts";
import type { Raster } from "./raster.ts";
import { areas, dilate, erode, label, maskOf, otsu, smooth } from "./pixels.ts";
import {
  anglesOf,
  areaOf,
  fitLine,
  homographyOf,
  hullOf,
  lengthOf,
  meet,
  ordered,
  proportionsOf,
  rectangle,
  runsOf,
} from "./quad.ts";
import { decode, lumaOf } from "./raster.ts";

/** A side of an original, by its real size. */
export type Target = { readonly widthMm: number; readonly heightMm: number };

/** What straightening a photo of one side of an original gives: the side cut out flat at its real proportions, or why not. */
export type Rectification =
  | {
      readonly condition: "rectified";
      readonly content: Uint8Array;
      readonly dpi: number;
    }
  | { readonly condition: "not_found" }
  | { readonly condition: "sideways" }
  | {
      readonly condition: "low_resolution";
      readonly dpi: number;
      readonly minimumDpi: number;
    }
  | { readonly condition: "blurry" }
  | { readonly condition: "unreadable" };

/** Below this, a card's smallest print, about 1.5 mm high, is a few pixels tall. */
const MINIMUM_DPI = 150;
const OUTPUT_DPI = 300;
const DETECT_EDGE = 1024;
/** Larger than any side needs at 300 dpi, a title deed's 360 mm included. */
const PHOTO_EDGE = 4800;
/** How far the proportions a quad shows may be from the side's: a guess at perspective error, not yet measured on real photos. */
const PROPORTIONS_ALLOWANCE = 0.08;
/** Small enough that a side too far from the camera is refused for its resolution, which says to come closer. */
const LEAST_COVER = 0.005;
const LEAST_SOLIDITY = 0.92;
const LEAST_ANGLE = 45;
/** Blur wider than this smears a card's smallest print. Tuned on drawn Specimens only. */
const MOST_BLUR_MM = 0.25;
const BLUR_DPI = 150;
const EDGE_WINDOW = 15;

type Shape = {
  readonly quad: Quad;
  readonly proportions: number;
  readonly area: number;
};

const borderPixels = (width: number, height: number): readonly number[] => [
  ...Array.from({ length: width }, (_, x) => x),
  ...Array.from({ length: width }, (_, x) => (height - 1) * width + x),
  ...Array.from({ length: height }, (_, y) => y * width),
  ...Array.from({ length: height }, (_, y) => y * width + width - 1),
];

const bordering = (
  { labels }: Labels,
  width: number,
  height: number,
): ReadonlySet<number> =>
  new Set(borderPixels(width, height).map((pixel) => labels[pixel] ?? 0));

/** The mask with every hole that does not reach the picture's edge filled in, as a card's print and photo are. */
const filled = (mask: Mask): Mask => {
  const holes = label({ ...mask, on: mask.on.map((value) => 1 - value) });
  const open = bordering(holes, mask.width, mask.height);
  return {
    ...mask,
    on: Uint8Array.from(mask.on, (value, pixel) => {
      const hole = holes.labels[pixel] ?? 0;
      return value === 1 || (hole > 0 && !open.has(hole)) ? 1 : 0;
    }),
  };
};

/** The leftmost and rightmost pixel of a shape in each row, and its top and bottom pixel in each column. */
const boundaryOf = (
  { labels }: Labels,
  width: number,
  height: number,
  which: number,
): readonly Point[] => {
  const left = new Int32Array(height).fill(-1);
  const right = new Int32Array(height).fill(-1);
  const top = new Int32Array(width).fill(-1);
  const bottom = new Int32Array(width).fill(-1);
  // hot path: every pixel of a 1024 px picture, for each candidate shape.
  for (let pixel = 0; pixel < labels.length; pixel += 1) {
    if (labels[pixel] !== which) continue;
    const x = pixel % width;
    const y = (pixel - x) / width;
    if ((left[y] ?? -1) < 0) left[y] = x;
    right[y] = x;
    if ((top[x] ?? -1) < 0) top[x] = y;
    bottom[x] = y;
  }
  const rows = Array.from(left.keys()).flatMap((y): Point[] =>
    (left[y] ?? -1) < 0
      ? []
      : [
          [left[y] ?? 0, y + 0.5],
          [(right[y] ?? 0) + 1, y + 0.5],
        ],
  );
  const columns = Array.from(top.keys()).flatMap((x): Point[] =>
    (top[x] ?? -1) < 0
      ? []
      : [
          [x + 0.5, top[x] ?? 0],
          [x + 0.5, (bottom[x] ?? 0) + 1],
        ],
  );
  return [...rows, ...columns];
};

/**
 * Four corners for a shape's outline: the four longest straight stretches
 * of its hull, each refitted to the outline points along it, met in turn.
 * A card's rounded corners fall between the stretches and pull nothing.
 */
const quadOf = (points: readonly Point[]): Quad | undefined => {
  const runs = runsOf(hullOf(points));
  const sides = runs
    .map((run, order) => ({ run, order, length: lengthOf(run.from, run.to) }))
    .toSorted((a, b) => b.length - a.length)
    .slice(0, 4)
    .toSorted((a, b) => a.order - b.order);
  const lines = sides.map(({ run: { from, to }, length }) => {
    const along: Point = [
      (to[0] - from[0]) / length,
      (to[1] - from[1]) / length,
    ];
    const near = points.filter(([x, y]) => {
      const t = ((x - from[0]) * along[0] + (y - from[1]) * along[1]) / length;
      const off = Math.abs((x - from[0]) * along[1] - (y - from[1]) * along[0]);
      return t > 0.05 && t < 0.95 && off <= Math.max(1.5, 0.015 * length);
    });
    return near.length >= 8 ? fitLine(near) : { point: from, direction: along };
  });
  const corners = lines.map((line, index) =>
    meet(lines[(index + 3) % 4] ?? line, line),
  );
  return sides.length === 4 && corners.every((corner) => corner !== undefined)
    ? ordered(corners)
    : undefined;
};

/** How far each pixel's colour is from the median colour along the picture's edge, which is the table. */
const awayFromTable = (raster: Raster): Plane => {
  const border = borderPixels(raster.width, raster.height);
  const median = [0, 1, 2].map((channel) => {
    const values = border
      .map((pixel) => raster.rgb[pixel * 3 + channel] ?? 0)
      .toSorted((a, b) => a - b);
    return values[Math.floor(values.length / 2)] ?? 0;
  });
  return {
    width: raster.width,
    height: raster.height,
    values: Float32Array.from(
      { length: raster.width * raster.height },
      (_, pixel) =>
        Math.min(
          1,
          Math.hypot(
            ...median.map(
              (value, channel) =>
                (raster.rgb[pixel * 3 + channel] ?? 0) - value,
            ),
          ) / 255,
        ),
    ),
  };
};

/**
 * The convex, near-rectangular quads in a picture that fill their shape.
 * Shapes come from splitting its brightness, lighter or darker than the
 * rest at three cuts, and its distance in colour from the table: a light
 * card on a light table differs in colour where it does not in brightness.
 */
const shapesOf = (picture: Raster): readonly Shape[] => {
  const { width, height } = picture;
  const grey = smooth(smooth(lumaOf(picture)));
  const away = smooth(smooth(awayFromTable(picture)));
  const { threshold } = otsu(grey.values);
  const apart = otsu(away.values).threshold;
  const masks = [
    ...[threshold - 0.08, threshold, threshold + 0.08].flatMap((cut) => [
      maskOf(grey, (value) => value > cut),
      maskOf(grey, (value) => value <= cut),
    ]),
    maskOf(away, (value) => value > apart),
    maskOf(away, (value) => value > apart / 2),
  ];
  return masks.flatMap((mask) => {
    const parts = label(filled(mask));
    const area = areas(parts);
    const touching = bordering(parts, width, height);
    return Array.from({ length: parts.count }, (_, i) => i + 1)
      .filter(
        (which) =>
          (area[which] ?? 0) >= LEAST_COVER * width * height &&
          !touching.has(which),
      )
      .flatMap((which): Shape[] => {
        const quad = quadOf(boundaryOf(parts, width, height, which));
        const quadArea = quad === undefined ? 0 : areaOf(quad);
        const sound =
          quad !== undefined &&
          (area[which] ?? 0) / quadArea >= LEAST_SOLIDITY &&
          anglesOf(quad).every(
            (angle) => angle >= LEAST_ANGLE && angle <= 180 - LEAST_ANGLE,
          );
        return sound
          ? [
              {
                quad,
                area: quadArea,
                proportions: proportionsOf(
                  quad,
                  [width / 2, height / 2],
                  Math.max(width, height),
                ),
              },
            ]
          : [];
      });
  });
};

const offBy = (proportions: number, target: number): number =>
  Math.abs(proportions / target - 1);

/** The largest shape that shows the target upright; failing that, whether one shows it turned a quarter. */
const found = (
  shapes: readonly Shape[],
  target: Target,
): { readonly shape?: Shape; readonly sideways: boolean } => {
  const proportions = target.widthMm / target.heightMm;
  const best = (fits: (shape: Shape) => number) =>
    shapes
      .filter((shape) => fits(shape) <= PROPORTIONS_ALLOWANCE)
      .toSorted((a, b) => b.area - a.area)
      .at(0);
  const upright = best((shape) => offBy(shape.proportions, proportions));
  const turned = best((shape) => offBy(1 / shape.proportions, proportions));
  return {
    shape: upright,
    sideways: upright === undefined && turned !== undefined,
  };
};

/** The resolution the photo holds the side at: the least, over its four edges, of pixels per inch of the real edge. */
const dpiOf = ([tl, tr, br, bl]: Quad, target: Target): number =>
  25.4 *
  Math.min(
    lengthOf(tl, tr) / target.widthMm,
    lengthOf(bl, br) / target.widthMm,
    lengthOf(tl, bl) / target.heightMm,
    lengthOf(tr, br) / target.heightMm,
  );

const scaled = (quad: Quad, by: number): Quad => [
  [quad[0][0] * by, quad[0][1] * by],
  [quad[1][0] * by, quad[1][1] * by],
  [quad[2][0] * by, quad[2][1] * by],
  [quad[3][0] * by, quad[3][1] * by],
];

const shrink = async (raster: Raster, width: number): Promise<Raster> => {
  const { data, info } = await sharp(raster.rgb, {
    raw: { width: raster.width, height: raster.height, channels: 3 },
  })
    .resize({ width })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, rgb: new Uint8Array(data) };
};

/** Samples the quad of a raster into a `width` × `height` rectangle, bilinearly. */
const warp = (
  raster: Raster,
  quad: Quad,
  width: number,
  height: number,
): Raster => {
  const [
    h11 = 0,
    h12 = 0,
    h13 = 0,
    h21 = 0,
    h22 = 0,
    h23 = 0,
    h31 = 0,
    h32 = 0,
  ] = homographyOf(rectangle(width, height), quad);
  const rgb = new Uint8Array(width * height * 3);
  const source = raster.rgb;
  const stride = raster.width * 3;
  // hot path: every pixel of the side at 300 dpi, 1011 x 638 for a card and 2835 x 4252 for a title deed.
  for (let v = 0; v < height; v += 1) {
    // hot path: the same warp, one row.
    for (let u = 0; u < width; u += 1) {
      const uu = u + 0.5;
      const vv = v + 0.5;
      const w = h31 * uu + h32 * vv + 1;
      const x = Math.min(
        Math.max((h11 * uu + h12 * vv + h13) / w - 0.5, 0),
        raster.width - 1.001,
      );
      const y = Math.min(
        Math.max((h21 * uu + h22 * vv + h23) / w - 0.5, 0),
        raster.height - 1.001,
      );
      const x0 = Math.floor(x);
      const y0 = Math.floor(y);
      const fx = x - x0;
      const fy = y - y0;
      const at = y0 * stride + x0 * 3;
      const out = (v * width + u) * 3;
      // hot path: the same warp, three channels.
      for (let c = 0; c < 3; c += 1) {
        const top =
          (source[at + c] ?? 0) * (1 - fx) + (source[at + 3 + c] ?? 0) * fx;
        const bottom =
          (source[at + stride + c] ?? 0) * (1 - fx) +
          (source[at + stride + 3 + c] ?? 0) * fx;
        rgb[out + c] = Math.round(top * (1 - fy) + bottom * fy);
      }
    }
  }
  return { width, height, rgb };
};

/**
 * How wide an edge's blur is, in pixels, as the median over the strongest
 * edges: a step of contrast C blurred by a Gaussian of width σ rises at most
 * C / (σ √(2π)) a pixel. Undefined when the picture has no clear edges.
 */
const blurOf = (grey: Plane): number | undefined => {
  const { width, height, values } = grey;
  // Wide enough to span an edge blurred past the limit, from side to side.
  const low = erode(grey, EDGE_WINDOW).values;
  const range = Float32Array.from(
    dilate(grey, EDGE_WINDOW).values,
    (high, pixel) => high - (low[pixel] ?? 0),
  );
  const slope = Float32Array.from(values, (_, pixel) => {
    const x = pixel % width;
    const y = (pixel - x) / width;
    const across =
      x > 0 && x < width - 1
        ? ((values[pixel + 1] ?? 0) - (values[pixel - 1] ?? 0)) / 2
        : 0;
    const down =
      y > 0 && y < height - 1
        ? ((values[pixel + width] ?? 0) - (values[pixel - width] ?? 0)) / 2
        : 0;
    return Math.hypot(across, down);
  });
  const edges = Array.from(slope.keys()).filter(
    (pixel) => (range[pixel] ?? 0) >= 0.15,
  );
  const strongest = edges
    .toSorted((a, b) => (slope[b] ?? 0) - (slope[a] ?? 0))
    .slice(0, Math.max(1, Math.floor(edges.length * 0.02)));
  const widths = strongest
    .map(
      (pixel) =>
        (range[pixel] ?? 0) / ((slope[pixel] ?? 1) * Math.sqrt(2 * Math.PI)),
    )
    .toSorted((a, b) => a - b);
  return edges.length < 50 ? undefined : widths[Math.floor(widths.length / 2)];
};

const isBlurry = async (side: Raster, dpi: number): Promise<boolean> => {
  const small =
    dpi > BLUR_DPI
      ? await shrink(side, Math.round((side.width * BLUR_DPI) / dpi))
      : side;
  const blur = blurOf(lumaOf(small));
  return (
    blur !== undefined && blur > (MOST_BLUR_MM / 25.4) * Math.min(dpi, BLUR_DPI)
  );
};

const encoded = async (side: Raster, dpi: number): Promise<Rectification> => ({
  condition: "rectified",
  content: new Uint8Array(
    await sharp(side.rgb, {
      raw: { width: side.width, height: side.height, channels: 3 },
    })
      .jpeg({ quality: 92, chromaSubsampling: "4:4:4" })
      .toBuffer(),
  ),
  dpi: Math.floor(dpi),
});

const flattened = async (
  raster: Raster,
  quad: Quad,
  dpi: number,
  target: Target,
): Promise<Rectification> => {
  const outDpi = Math.min(OUTPUT_DPI, dpi);
  const width = Math.round((target.widthMm / 25.4) * outDpi);
  const height = Math.round((target.heightMm / 25.4) * outDpi);
  // Sampling a quad much larger than the output skips pixels: shrink the photo first.
  const by = Math.min(
    1,
    (1.5 * width) /
      ((lengthOf(quad[0], quad[1]) + lengthOf(quad[3], quad[2])) / 2),
  );
  const source =
    by < 1 ? await shrink(raster, Math.round(raster.width * by)) : raster;
  const side = warp(
    source,
    scaled(quad, source.width / raster.width),
    width,
    height,
  );
  return (await isBlurry(side, outDpi))
    ? { condition: "blurry" }
    : encoded(side, dpi);
};

const cutOut = async (
  raster: Raster,
  quad: Quad,
  target: Target,
): Promise<Rectification> => {
  const dpi = dpiOf(quad, target);
  return dpi < MINIMUM_DPI
    ? {
        condition: "low_resolution",
        dpi: Math.floor(dpi),
        minimumDpi: MINIMUM_DPI,
      }
    : flattened(raster, quad, dpi, target);
};

const fromRaster = async (
  raster: Raster,
  target: Target,
): Promise<Rectification> => {
  const small = await shrink(
    raster,
    Math.round(
      (raster.width * DETECT_EDGE) / Math.max(raster.width, raster.height),
    ),
  );
  const { shape, sideways } = found(shapesOf(small), target);
  return shape === undefined
    ? { condition: sideways ? "sideways" : "not_found" }
    : cutOut(raster, scaled(shape.quad, raster.width / small.width), target);
};

/**
 * Finds one side of an original in a photo and cuts it out flat at its real
 * proportions, at 300 dpi or what the photo holds, as JPEG without metadata.
 * The side must lie upright within 45°, apart, whole and in focus.
 */
export const rectify = async (
  photo: Uint8Array,
  target: Target,
): Promise<Rectification> => {
  const raster = await decode(photo, PHOTO_EDGE);
  return raster === undefined
    ? { condition: "unreadable" }
    : fromRaster(raster, target);
};
