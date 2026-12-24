import { maxBy } from "es-toolkit";

import type { Plane } from "./pixels.ts";
import type { Point, Quad } from "./quad.ts";
import type { Raster } from "./raster.ts";
import { modelIn, planesOf, scaled } from "./models.ts";
import { areas, label, maskOf } from "./pixels.ts";
import { apart } from "./quad.ts";
import { framed, resized } from "./raster.ts";

const docAligner = modelIn("docaligner-lcnet100.onnx");
const docCornerNet = modelIn("doccornernet-lean.onnx");

const DOC_ALIGNER_EDGE = 256;
const HEATMAP_EDGE = 128;
/** Lower than DocAligner's own 0.3, which gives up on more photos; the answers have to agree anyway. */
const LEAST_HEAT = 0.1;
const DOC_CORNER_NET_EDGE = 224;
/** The margin put around the photo for a second look: a page that reaches the photo's edge has a corner there to be seen. */
const FRAME = 0.08;
/** How far two answers may be apart and still agree, as a share of the page's diagonal. */
const AGREEMENT = 0.05;

/** The middle of a heatmap's largest warm patch, as shares of its width and height. */
const warmest = (heat: Plane): Point | undefined => {
  const patches = label(maskOf(heat, (value) => value >= LEAST_HEAT));
  const area = areas(patches);
  const largest = maxBy(
    Array.from({ length: patches.count }, (_, index) => index + 1),
    (which) => area[which] ?? 0,
  );
  const warm = Array.from(heat.values.keys()).filter(
    (pixel) => patches.labels[pixel] === largest,
  );
  const mean = (along: (pixel: number) => number) =>
    warm.reduce(
      (sum, pixel) => sum + (heat.values[pixel] ?? 0) * (along(pixel) + 0.5),
      0,
    ) / warm.reduce((sum, pixel) => sum + (heat.values[pixel] ?? 0), 0);
  return largest === undefined
    ? undefined
    : [
        mean((pixel) => pixel % heat.width) / heat.width,
        mean((pixel) => Math.floor(pixel / heat.width)) / heat.height,
      ];
};

const quadFrom = (
  corners: readonly (Point | undefined)[],
): Quad | undefined => {
  const [a, b, c, d] = corners;
  return a && b && c && d ? [a, b, c, d] : undefined;
};

const byDocAligner = async (photo: Raster): Promise<Quad | undefined> => {
  const small = await resized(photo, DOC_ALIGNER_EDGE, DOC_ALIGNER_EDGE);
  const { heatmap = new Float32Array() } = await docAligner(
    planesOf(small, (value) => value / 255),
    [1, 3, DOC_ALIGNER_EDGE, DOC_ALIGNER_EDGE],
  );
  const size = HEATMAP_EDGE * HEATMAP_EDGE;
  return quadFrom(
    [0, 1, 2, 3].map((corner) =>
      warmest({
        width: HEATMAP_EDGE,
        height: HEATMAP_EDGE,
        values: heatmap.subarray(corner * size, (corner + 1) * size),
      }),
    ),
  );
};

const byDocAlignerFramed = async (photo: Raster): Promise<Quad | undefined> => {
  const quad = await byDocAligner(await framed(photo, FRAME));
  const unframed = (share: number) => share * (1 + 2 * FRAME) - FRAME;
  return (
    quad && quadFrom(quad.map(([x, y]): Point => [unframed(x), unframed(y)]))
  );
};

const byDocCornerNet = async (photo: Raster): Promise<Quad | undefined> => {
  const { rgb } = await resized(
    photo,
    DOC_CORNER_NET_EDGE,
    DOC_CORNER_NET_EDGE,
  );
  const { coords = new Float32Array() } = await docCornerNet(
    Float32Array.from(rgb, (value, at) => scaled(value, at % 3)),
    [1, DOC_CORNER_NET_EDGE, DOC_CORNER_NET_EDGE, 3],
  );
  return quadFrom(
    [0, 2, 4, 6].map((at): Point => [coords[at] ?? 0, coords[at + 1] ?? 0]),
  );
};

/**
 * The corners of the page a photo shows, clockwise on screen, or undefined
 * when two of three answers do not agree on them: no one answer is right
 * often enough to cut a page by.
 */
export const cornersOf = async (photo: Raster): Promise<Quad | undefined> => {
  // One after another: the runtime has one thread, and runs one model at a time.
  const first = await byDocAligner(photo);
  const again = await byDocAlignerFramed(photo);
  const other = await byDocCornerNet(photo);
  const inPixels = (quad: Quad | undefined) =>
    quad &&
    quadFrom(quad.map(([x, y]): Point => [x * photo.width, y * photo.height]));
  const [a, b, c] = [inPixels(first), inPixels(again), inPixels(other)];
  const agreed = (
    [
      [a, c],
      [b, c],
      [a, b],
    ] as const
  ).find(([one, two]) => one && two && apart(one, two) <= AGREEMENT);
  return agreed?.[0];
};
