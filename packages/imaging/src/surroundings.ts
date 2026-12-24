import type { Point, Quad } from "./quad.ts";
import type { Raster } from "./raster.ts";
import { lengthOf } from "./quad.ts";

const SAMPLES = 40;
/** How far inside and outside an edge to look, as a share of the page's diagonal. */
const REACH = 0.02;

/** How far the colour outside each edge of a quad is from the colour just inside it, from 0 to 1. */
const contrastsOf = (photo: Raster, quad: Quad): readonly number[] => {
  const reach = REACH * lengthOf(quad[0], quad[2]);
  const colourAt = ([x, y]: Point): readonly number[] => {
    const column = Math.min(Math.max(Math.round(x), 0), photo.width - 1);
    const row = Math.min(Math.max(Math.round(y), 0), photo.height - 1);
    const at = (row * photo.width + column) * 3;
    return [0, 1, 2].map((channel) => photo.rgb[at + channel] ?? 0);
  };
  return quad.map((from, index) => {
    const to = quad[(index + 1) % 4] ?? from;
    const length = lengthOf(from, to);
    const outward: Point = [
      ((to[1] - from[1]) / length) * reach,
      (-(to[0] - from[0]) / length) * reach,
    ];
    const steps = Array.from({ length: SAMPLES }, (_, step) => {
      const share = 0.1 + (0.8 * step) / (SAMPLES - 1);
      const x = from[0] + (to[0] - from[0]) * share;
      const y = from[1] + (to[1] - from[1]) * share;
      const outside = colourAt([x + outward[0], y + outward[1]]);
      const inside = colourAt([x - outward[0], y - outward[1]]);
      return (
        Math.hypot(
          ...inside.map((value, channel) => value - (outside[channel] ?? 0)),
        ) /
        (255 * Math.sqrt(3))
      );
    });
    return steps.toSorted((a, b) => a - b)[SAMPLES / 2] ?? 0;
  });
};

const LEAST_CONTRAST = 0.05;

/** Whether a quad is the edge of something, on three sides at least: a box printed inside a page has the same paper on both sides of its lines. */
export const standsOut = (photo: Raster, quad: Quad): boolean =>
  contrastsOf(photo, quad).filter((contrast) => contrast >= LEAST_CONTRAST)
    .length >= 3;
