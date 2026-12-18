import { convertPixels } from "@visioncortex/vtracer";

import type { Mask } from "./pixels.ts";
import { inkOf } from "./ink.ts";
import { decode } from "./raster.ts";

/** A signature 1600 px across holds more detail than a copy prints it at. */
const LONG_EDGE = 1600;
const MARGIN = 4;

/** What tracing a photo of a handwritten signature gives: filled outlines as SVG paths, or why it gave none. */
export type Trace =
  | { readonly condition: "traced"; readonly svg: string }
  | { readonly condition: "no_ink" }
  | { readonly condition: "unreadable" };

type Box = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
};

const boxOf = ({ width, on }: Mask): Box | undefined =>
  on.reduce<Box | undefined>((box, value, pixel) => {
    const x = pixel % width;
    const y = (pixel - x) / width;
    return value !== 1
      ? box
      : {
          left: Math.min(box?.left ?? x, x),
          top: Math.min(box?.top ?? y, y),
          right: Math.max(box?.right ?? x, x),
          bottom: Math.max(box?.bottom ?? y, y),
        };
  }, undefined);

/** The ink black on white, cut to its box with a margin, as RGBA for the tracer. */
const blackOnWhite = (mask: Mask, box: Box) => {
  const width = box.right - box.left + 1 + 2 * MARGIN;
  const height = box.bottom - box.top + 1 + 2 * MARGIN;
  const inkAt = (x: number, y: number) => {
    const sx = x + box.left - MARGIN;
    const sy = y + box.top - MARGIN;
    return (
      sx >= 0 &&
      sy >= 0 &&
      sx < mask.width &&
      sy < mask.height &&
      mask.on[sy * mask.width + sx] === 1
    );
  };
  const rgba = Uint8Array.from({ length: width * height * 4 }, (_, byte) => {
    const pixel = Math.floor(byte / 4);
    return byte % 4 === 3 || !inkAt(pixel % width, Math.floor(pixel / width))
      ? 255
      : 0;
  });
  return { rgba, width, height };
};

/**
 * Outlines the ink with VTracer. `cutout` keeps the holes of loops as
 * subpaths of their shape, so the outlines never overlap and fill the same
 * under either fill rule.
 */
const outlined = (mask: Mask, box: Box): Trace => {
  const { rgba, width, height } = blackOnWhite(mask, box);
  const svg = convertPixels(rgba, width, height, {
    clustering: "bw",
    binaryThreshold: 128,
    mode: "spline",
    hierarchical: "cutout",
    filterSpeckle: 2,
  });
  return svg.includes("<path")
    ? { condition: "traced", svg }
    : { condition: "no_ink" };
};

const traced = (mask: Mask): Trace => {
  const box = boxOf(mask);
  return box === undefined ? { condition: "no_ink" } : outlined(mask, box);
};

export const trace = async (photo: Uint8Array): Promise<Trace> => {
  const raster = await decode(photo, LONG_EDGE);
  return raster === undefined
    ? { condition: "unreadable" }
    : traced(inkOf(raster));
};
