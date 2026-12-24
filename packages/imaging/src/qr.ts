import { readFile } from "node:fs/promises";
import { attemptAsync, once } from "es-toolkit";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";

import { isHeic } from "./heic.ts";
import { decode, encoded } from "./raster.ts";

/**
 * zxing-wasm fetches its WebAssembly from a CDN unless it is handed the
 * bytes, even in Node: the vault loads the copy it was installed with.
 */
const ready = once(async () => {
  const wasm = await readFile(
    new URL(import.meta.resolve("zxing-wasm/reader/zxing_reader.wasm")),
  );
  await prepareZXingModule({
    overrides: { wasmBinary: wasm.buffer },
    fireImmediately: true,
  });
});

/** Finds modules of about two pixels, so no phone's photo is made smaller. */
const LONG_EDGE = 8192;

const readableByZxing = async (image: Uint8Array): Promise<Uint8Array> => {
  const photo = isHeic(image) ? await decode(image, LONG_EDGE) : undefined;
  return photo === undefined ? image : encoded(photo);
};

/**
 * The bytes of the QR codes a photo or scan shows, none when it shows none
 * or is not a PNG, JPEG or HEIC. ZXing decodes all but HEIC itself and finds a code
 * at any angle, so the photo needs no turning first.
 */
export const qrCodesIn = async (
  image: Uint8Array,
): Promise<readonly Uint8Array[]> => {
  await ready();
  const [, found] = await attemptAsync(async () =>
    readBarcodes(await readableByZxing(image), {
      formats: ["QRCode"],
      tryHarder: true,
    }),
  );
  return (found ?? [])
    .filter(({ isValid }) => isValid)
    .map(({ bytes }) => bytes);
};
