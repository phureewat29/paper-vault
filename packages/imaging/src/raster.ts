import { attemptAsync } from "es-toolkit";
import sharp from "sharp";

import type { Plane } from "./pixels.ts";

/** An upright photo as 8-bit RGB, row after row. */
export type Raster = {
  readonly width: number;
  readonly height: number;
  readonly rgb: Uint8Array;
};

/**
 * Decodes a PNG or JPEG the way it is meant to be seen: turned by its EXIF
 * orientation, laid on white where it is transparent (a signature exported
 * from an app often is), and no larger than `longEdge` on its long side.
 */
export const decode = async (
  content: Uint8Array,
  longEdge: number,
): Promise<Raster | undefined> => {
  const [, decoded] = await attemptAsync(() =>
    sharp(content, { failOn: "error" })
      .autoOrient()
      .flatten({ background: "#ffffff" })
      .resize({
        width: longEdge,
        height: longEdge,
        fit: "inside",
        withoutEnlargement: true,
      })
      .toColourspace("srgb")
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true }),
  );
  return decoded === null
    ? undefined
    : {
        width: decoded.info.width,
        height: decoded.info.height,
        rgb: new Uint8Array(decoded.data),
      };
};

/** One channel of a raster, 0 to 1. */
export const channelOf = (raster: Raster, channel: number): Plane => ({
  width: raster.width,
  height: raster.height,
  values: Float32Array.from(
    { length: raster.width * raster.height },
    (_, pixel) => (raster.rgb[pixel * 3 + channel] ?? 0) / 255,
  ),
});

/** Rec. 601 luma, 0 to 1. */
export const lumaOf = (raster: Raster): Plane => ({
  width: raster.width,
  height: raster.height,
  values: Float32Array.from(
    { length: raster.width * raster.height },
    (_, pixel) =>
      (0.299 * (raster.rgb[pixel * 3] ?? 0) +
        0.587 * (raster.rgb[pixel * 3 + 1] ?? 0) +
        0.114 * (raster.rgb[pixel * 3 + 2] ?? 0)) /
      255,
  ),
});
