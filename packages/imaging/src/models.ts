import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { once } from "es-toolkit";
import { env, InferenceSession, Tensor } from "onnxruntime-web/wasm";

import type { Raster } from "./raster.ts";

const assetAt = (name: string): string =>
  fileURLToPath(new URL(`../assets/${name}`, import.meta.url));

const runtime = once(() => {
  env.wasm.numThreads = 1;
  env.wasm.wasmBinary = readFileSync(
    fileURLToPath(
      import.meta.resolve("onnxruntime-web/ort-wasm-simd-threaded.wasm"),
    ),
  );
});

type Shape = readonly [number, number, number, number];

export type Model = (
  input: Float32Array,
  shape: Shape,
) => Promise<Readonly<Record<string, Float32Array>>>;

/** A model from `assets`, read on its first run: a vault that is given no photo never loads one. */
export const modelIn = (asset: string): Model => {
  const session = once(() => {
    runtime();
    // The runtime prints its warnings on stderr, which holds a command's JSON (F5).
    return InferenceSession.create(readFileSync(assetAt(asset)), {
      logSeverityLevel: 3,
    });
  });
  return async (input, shape) => {
    const loaded = await session();
    const [name = ""] = loaded.inputNames;
    const outputs = await loaded.run({
      [name]: new Tensor("float32", input, shape),
    });
    return Object.fromEntries(
      Object.entries(outputs).flatMap(([output, { data }]) =>
        data instanceof Float32Array ? [[output, data]] : [],
      ),
    );
  };
};

/** The mean and standard deviation of ImageNet's channels, which a model's input is scaled by. */
const MEAN = [0.485, 0.456, 0.406] as const;
const DEVIATION = [0.229, 0.224, 0.225] as const;

export const scaled = (value: number, channel: number): number =>
  (value / 255 - (MEAN[channel] ?? 0)) / (DEVIATION[channel] ?? 1);

/** A raster as a model takes it with its channels one after another, blue first. */
export const planesOf = (
  { rgb }: Raster,
  valueOf: (value: number, channel: number) => number,
): Float32Array => {
  const size = rgb.length / 3;
  return Float32Array.from(rgb, (_, at) => {
    const channel = Math.floor(at / size);
    return valueOf(rgb[(at % size) * 3 + 2 - channel] ?? 0, channel);
  });
};
