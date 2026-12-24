import type { Sharp } from "sharp";
import { attemptAsync } from "es-toolkit";
import sharp from "sharp";

import type { Plane } from "./pixels.ts";
import { decodeHeic, isHeic } from "./heic.ts";

/** An upright photo as 8-bit RGB, row after row. */
export type Raster = {
  readonly width: number;
  readonly height: number;
  readonly rgb: Uint8Array;
};

const sharpOf = ({ rgb, width, height }: Raster) =>
  sharp(rgb, { raw: { width, height, channels: 3 } });

/**
 * Decodes a PNG, JPEG or HEIC the way it is meant to be seen: turned by its EXIF
 * orientation, laid on white where it is transparent (a signature exported
 * from an app often is), and no larger than `longEdge` on its long side.
 */
export const decode = async (
  content: Uint8Array,
  longEdge: number,
): Promise<Raster | undefined> => {
  const heic = isHeic(content) ? await decodeHeic(content) : undefined;
  const [, decoded] = await attemptAsync(() =>
    (heic === undefined ? sharp(content, { failOn: "error" }) : sharpOf(heic))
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

const rasterOf = async (picture: Sharp): Promise<Raster> => {
  const { data, info } = await picture
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, rgb: new Uint8Array(data) };
};

export const resized = (
  raster: Raster,
  width: number,
  height: number,
): Promise<Raster> =>
  rasterOf(sharpOf(raster).resize(width, height, { fit: "fill" }));

/** The raster on grey, with a margin of `share` of its width and height around it. */
export const framed = (raster: Raster, share: number): Promise<Raster> => {
  const across = Math.round(raster.width * share);
  const down = Math.round(raster.height * share);
  return rasterOf(
    sharpOf(raster).extend({
      left: across,
      right: across,
      top: down,
      bottom: down,
      background: "#808080",
    }),
  );
};

/** The raster under a Gaussian blur wide enough to leave no edge. */
export const softened = (raster: Raster): Promise<Raster> =>
  rasterOf(sharpOf(raster).blur(5));

/** A rectangle of a raster, in whole pixels. */
export type Window = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

export const windowOf = (raster: Raster, window: Window): Promise<Raster> =>
  rasterOf(sharpOf(raster).extract(window));

/** As JPEG without metadata. */
export const encoded = async (raster: Raster): Promise<Uint8Array> =>
  new Uint8Array(
    await sharpOf(raster)
      .jpeg({ quality: 92, chromaSubsampling: "4:4:4" })
      .toBuffer(),
  );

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
