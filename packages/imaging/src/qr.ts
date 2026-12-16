import { readFile } from "node:fs/promises";
import { attemptAsync, once } from "es-toolkit";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";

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

/**
 * The bytes of the QR codes a photo or scan shows, none when it shows none
 * or is not a PNG or JPEG. ZXing decodes the file itself and finds a code
 * at any angle, so the photo needs no turning first.
 */
export const qrCodesIn = async (
  image: Uint8Array,
): Promise<readonly Uint8Array[]> => {
  await ready();
  const [, found] = await attemptAsync(() =>
    readBarcodes(image, { formats: ["QRCode"], tryHarder: true }),
  );
  return (found ?? [])
    .filter(({ isValid }) => isValid)
    .map(({ bytes }) => bytes);
};
