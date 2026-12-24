import type { Quad } from "./quad.ts";
import type { Raster } from "./raster.ts";
import { homographyOf, lengthOf, rectangle } from "./quad.ts";
import { resized } from "./raster.ts";

const scaledTo = (quad: Quad, from: Raster, to: Raster): Quad => {
  const [across, down] = [to.width / from.width, to.height / from.height];
  const [[ax, ay], [bx, by], [cx, cy], [dx, dy]] = quad;
  return [
    [ax * across, ay * down],
    [bx * across, by * down],
    [cx * across, cy * down],
    [dx * across, dy * down],
  ];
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

/** What a quad of a photo shows, laid flat as a `width` × `height` rectangle. */
export const flattened = async (
  photo: Raster,
  quad: Quad,
  width: number,
  height: number,
): Promise<Raster> => {
  const [tl, tr, br, bl] = quad;
  // Sampling a quad much larger than the output skips pixels: shrink the photo first.
  const by = Math.min(
    1,
    (1.5 * width) / ((lengthOf(tl, tr) + lengthOf(bl, br)) / 2),
  );
  const source =
    by < 1
      ? await resized(
          photo,
          Math.round(photo.width * by),
          Math.round(photo.height * by),
        )
      : photo;
  return warp(source, scaledTo(quad, photo, source), width, height);
};
