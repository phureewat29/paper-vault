import { attemptAsync } from "es-toolkit";

import type { Raster } from "./raster.ts";

const FTYP = [0x66, 0x74, 0x79, 0x70];

/** Whether a file starts as an iPhone's HEIC photo does: with an ISO media "ftyp" box, which no PNG or JPEG has. */
export const isHeic = (content: Uint8Array): boolean =>
  FTYP.every((byte, at) => content[at + 4] === byte);

/** Whether every box the file starts is all there. libheif paints what a photo cut short lacks in one colour, and says nothing. */
const isWhole = (content: Uint8Array, from = 0): boolean => {
  const left = content.byteLength - from;
  if (left < 8) return left === 0;
  const box = new DataView(content.buffer, content.byteOffset + from, left);
  const size = box.getUint32(0);
  // 0 means "to the end", and 1 that the size follows in 64 bits.
  if (size === 0) return true;
  if (size === 1 && left < 16) return false;
  const length = size === 1 ? Number(box.getBigUint64(8)) : size;
  return length >= 8 && length <= left && isWhole(content, from + length);
};

/**
 * Decodes a HEIC photo, turned as the phone held it. sharp's own libheif
 * reads AV1 only, for patents on HEVC. libheif-js keeps what it allocates,
 * a few hundred megabytes for a large photo, until its instance goes, so
 * each photo gets an instance of its own.
 */
export const decodeHeic = async (
  content: Uint8Array,
): Promise<Raster | undefined> => {
  if (!isWhole(content)) return undefined;
  const [, decoded] = await attemptAsync(async () => {
    const { default: instantiate } =
      await import("libheif-js/libheif-wasm/libheif-bundle.mjs");
    const libheif = instantiate();
    const context = libheif.heif_context_alloc();
    libheif.heif_context_read_from_memory(context, content);
    return libheif.heif_js_decode_image2(
      libheif.heif_js_context_get_primary_image_handle(context),
      libheif.heif_colorspace.heif_colorspace_RGB,
      libheif.heif_chroma.heif_chroma_interleaved_RGB,
    );
  });
  const [channel] = decoded?.channels ?? [];
  if (channel === undefined) return undefined;
  const { width, height, stride, data } = channel;
  const rgb = new Uint8Array(width * height * 3);
  Array.from({ length: height }, (_, row) => {
    const from = row * stride;
    rgb.set(data.subarray(from, from + width * 3), row * width * 3);
  });
  return { width, height, rgb };
};
