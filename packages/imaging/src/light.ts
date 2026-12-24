import { clamp } from "es-toolkit";

import type { Raster } from "./raster.ts";
import { dilate } from "./pixels.ts";
import { lumaOf, resized, softened } from "./raster.ts";

const SMALL_EDGE = 160;
/** Wider than a line of print, so that every window has some paper in it. */
const WINDOW = 13;
const PAPER = 0.96;
/** What is darker than this share of the brightest paper is taken to be printed, not shadow, so a dark picture stays dark. */
const DEEPEST_SHADOW = 0.45;

/**
 * A page of paper with its light evened out: each place over how bright the
 * paper is there, all three channels alike, so that no colour changes hue.
 */
export const evened = async (page: Raster): Promise<Raster> => {
  const by = SMALL_EDGE / Math.max(page.width, page.height);
  const small = await resized(
    page,
    Math.max(1, Math.round(page.width * by)),
    Math.max(1, Math.round(page.height * by)),
  );
  const paper = dilate(lumaOf(small), WINDOW);
  const sorted = paper.values.toSorted();
  const brightest = sorted[Math.floor(sorted.length * 0.9)] ?? 1;
  const floor = Math.max(brightest * DEEPEST_SHADOW, 0.1);
  const level = Uint8Array.from(paper.values, (value) =>
    Math.round(255 * Math.max(value, floor)),
  );
  const { rgb: levels } = await resized(
    await softened({
      ...small,
      rgb: Uint8Array.from(
        small.rgb,
        (_, at) => level[Math.floor(at / 3)] ?? 0,
      ),
    }),
    page.width,
    page.height,
  );
  return {
    ...page,
    rgb: Uint8Array.from(page.rgb, (value, at) =>
      clamp(Math.round((value * 255 * PAPER) / (levels[at] ?? 255)), 0, 255),
    ),
  };
};
