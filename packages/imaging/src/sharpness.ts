import type { Plane } from "./pixels.ts";
import type { Raster } from "./raster.ts";
import { dilate, erode } from "./pixels.ts";
import { lumaOf, resized } from "./raster.ts";

/** Every page is judged at one resolution, so that the limit means the same for all. */
const JUDGED_DPI = 150;
/**
 * How wide blur may be before it smears a page's smallest print, which
 * grows with the page. On drawn pages, sharp cards measured 0.18 mm at most
 * and half-blurred ones 0.35 mm at least; sharp title deeds 0.38 mm at
 * most and half-blurred ones 0.62 mm at least.
 */
const mostBlurOf = (longEdgeMm: number): number =>
  Math.max(0.25, longEdgeMm / 750);
const EDGE_WINDOW = 15;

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

const ninthOf = (grey: Plane, column: number, row: number): Plane => {
  const width = Math.floor(grey.width / 3);
  const height = Math.floor(grey.height / 3);
  return {
    width,
    height,
    values: Float32Array.from({ length: width * height }, (_, pixel) => {
      const x = column * width + (pixel % width);
      const y = row * height + Math.floor(pixel / width);
      return grey.values[y * grey.width + x] ?? 0;
    }),
  };
};

/** The blur of the second worst ninth of a page, in millimetres: a phone often focuses on one part of a page and misses the rest, and the soft edge of a shadow in one ninth is no blur. */
const partBlurOf = async (page: Raster, dpi: number): Promise<number> => {
  const by = JUDGED_DPI / dpi;
  const width = Math.round(page.width * by);
  const height = Math.round(page.height * by);
  const grey = lumaOf(await resized(page, width, height));
  const ninths = [0, 1, 2].flatMap((row) =>
    [0, 1, 2].map((column) => ninthOf(grey, column, row)),
  );
  const [, second = 0] = ninths
    .map((ninth) => blurOf(ninth) ?? 0)
    .toSorted((a, b) => b - a);
  return (second * 25.4) / JUDGED_DPI;
};

export const isBlurry = async (page: Raster, dpi: number): Promise<boolean> =>
  (await partBlurOf(page, dpi)) >
  mostBlurOf((Math.max(page.width, page.height) * 25.4) / dpi);
