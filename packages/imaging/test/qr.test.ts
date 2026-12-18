import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import sharp from "sharp";
import { prepareZXingModule, writeBarcode } from "zxing-wasm/writer";

import { qrCodesIn } from "../src/qr.ts";

// The vault must never fetch code: any request from here on fails the test.
globalThis.fetch = () => Promise.reject(new Error("no network in the vault"));

await prepareZXingModule({
  overrides: {
    wasmBinary: (
      await readFile(
        new URL(import.meta.resolve("zxing-wasm/writer/zxing_writer.wasm")),
      )
    ).buffer,
  },
  fireImmediately: true,
});

// As long as a Digital seal with a Thai name, purpose and recipient: 323 bytes, version 13.
const SEAL = Uint8Array.from({ length: 323 }, (_, at) => (at * 37 + 11) % 256);
const PAGE = { width: 2480, height: 3508 };
const DOTS_PER_MM = 300 / 25.4;

/** An A4 page at 300 dpi with the QR code in the Footer's corner, 0.28 mm a module. */
const printedPage = async (bytes: Uint8Array): Promise<Buffer> => {
  const { svg, symbol } = await writeBarcode(bytes, {
    format: "QRCode",
    ecLevel: "M",
    addQuietZones: false,
  });
  const side = Math.round(symbol.width * 0.28 * DOTS_PER_MM);
  const qr = await sharp(Buffer.from(svg))
    .resize(side, side, { kernel: "nearest" })
    .png()
    .toBuffer();
  return sharp({
    create: { ...PAGE, channels: 3, background: "#ffffff" },
  })
    .composite([
      {
        input: qr,
        left: PAGE.width - 236 - side,
        top: PAGE.height - 75 - side,
      },
    ])
    .png()
    .toBuffer();
};

test("reads the QR code off a phone photo of a printed copy", async () => {
  const photo = await sharp(await printedPage(SEAL))
    .rotate(-6, { background: "#5a5a5a" })
    .resize({ width: 3000 })
    .blur(1.2)
    .jpeg({ quality: 80 })
    .toBuffer();
  assert.deepEqual(await qrCodesIn(photo), [SEAL]);
});

test("reads it off a scan at 200 dpi, two pixels a module", async () => {
  const scan = await sharp(await printedPage(SEAL))
    .resize({ width: 1654 })
    .png()
    .toBuffer();
  assert.deepEqual(await qrCodesIn(scan), [SEAL]);
});

test("finds none on a page without one, or in what is not an image", async () => {
  const blank = await sharp({
    create: { width: 800, height: 600, channels: 3, background: "#ffffff" },
  })
    .png()
    .toBuffer();
  assert.deepEqual(await qrCodesIn(blank), []);
  assert.deepEqual(await qrCodesIn(new TextEncoder().encode("%PDF-1.7")), []);
});
