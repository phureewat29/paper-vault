import { maxBy, sumBy } from "es-toolkit";

import type { Raster } from "./raster.ts";
import { modelIn, planesOf, scaled } from "./models.ts";
import { resized, windowOf } from "./raster.ts";

const ppLcNet = modelIn("pp-lcnet-doc-ori.onnx");

const SHORT_EDGE = 256;
const INPUT_EDGE = 224;
/** Below this the model may be guessing, and people hold a camera upright more often than not. On photos of real cards it was this sure 203 times of 206, and never wrong; on a page of bars it said 0.76. */
const LEAST_SURE = 0.9;

/** How many quarter turns clockwise a page has been turned from upright. */
export type QuarterTurns = 0 | 1 | 2 | 3;

export const QUARTER_TURNS: readonly QuarterTurns[] = [0, 1, 2, 3];

/**
 * How far `page` is turned, out of the `possible` turns. Upright, where it
 * is possible, holds unless the model is sure of another. Of a page on its
 * side neither way is the usual one, so the likelier holds. None holds when
 * the model is sure of a turn that is not possible: an open passbook has
 * the proportions of one page on its side, and stands upright.
 */
export const turnsOf = async (
  page: Raster,
  possible: readonly QuarterTurns[],
): Promise<QuarterTurns | undefined> => {
  const by = SHORT_EDGE / Math.min(page.width, page.height);
  const small = await resized(
    page,
    Math.round(page.width * by),
    Math.round(page.height * by),
  );
  const middle = await windowOf(small, {
    left: Math.floor((small.width - INPUT_EDGE) / 2),
    top: Math.floor((small.height - INPUT_EDGE) / 2),
    width: INPUT_EDGE,
    height: INPUT_EDGE,
  });
  const [chances] = Object.values(
    await ppLcNet(planesOf(middle, scaled), [1, 3, INPUT_EDGE, INPUT_EDGE]),
  );
  const chanceOf = (turns: QuarterTurns) => chances?.[turns] ?? 0;
  const sure = QUARTER_TURNS.find((turns) => chanceOf(turns) >= LEAST_SURE);
  if (sure !== undefined && !possible.includes(sure)) return undefined;
  const total = sumBy(possible, chanceOf);
  const likeliest = maxBy([...possible], chanceOf) ?? 0;
  return possible.includes(0) && chanceOf(likeliest) / total < LEAST_SURE
    ? 0
    : likeliest;
};
