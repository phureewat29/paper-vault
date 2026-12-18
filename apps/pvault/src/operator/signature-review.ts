import { once } from "node:events";
import { createInterface } from "node:readline";

import type { Drawing } from "@paper-vault/core/custody";
import type { Result } from "@paper-vault/core/result";
import type { Trace } from "@paper-vault/imaging";
import { andThen, andThenAsync, err, ok } from "@paper-vault/core/result";
import { preview, trace } from "@paper-vault/imaging";

import type { Rejection } from "../outcome.ts";
import { newFileAt, saved } from "../files.ts";

type Drawn = Extract<Drawing, { readonly svg: string }>;

const PHOTO_MAGIC: readonly (readonly number[])[] = [
  [0x89, 0x50, 0x4e, 0x47],
  [0xff, 0xd8, 0xff],
];

const isPhoto = (content: Uint8Array): boolean =>
  PHOTO_MAGIC.some((magic) => magic.every((byte, at) => content[at] === byte));

const photoDrawing = (
  traced: Trace,
  path: string,
): Result<Drawn, Rejection> => {
  switch (traced.condition) {
    case "traced":
      return ok({ via: "photo", svg: traced.svg });
    case "no_ink":
      return err({ kind: "no_ink", path });
    case "unreadable":
      return err({ kind: "unsupported_format", path });
  }
};

/** An SVG file is pen paths; a PNG or JPEG is a photo, traced to the outlines of its ink. */
export const drawingOf = async (
  content: Uint8Array,
  path: string,
): Promise<Result<Drawn, Rejection>> =>
  isPhoto(content)
    ? photoDrawing(await trace(content), path)
    : ok({ via: "svg", svg: new TextDecoder().decode(content) });

/** Asks on stderr and reads one line of stdin. The end of input answers nothing. */
const answerTo = async (question: string): Promise<string> => {
  const lines = createInterface({ input: process.stdin, terminal: false });
  process.stderr.write(question);
  const said: readonly unknown[] = await Promise.race([
    once(lines, "line"),
    once(lines, "close"),
  ]);
  const [answer] = said;
  lines.close();
  // A terminal echoes the answer and its newline; piped input does not, and the outcome needs a line of its own.
  if (!process.stdin.isTTY) process.stderr.write("\n");
  return typeof answer === "string" ? answer : "";
};

/**
 * Shows the HandwrittenSignature as it will be stored, in the terminal and,
 * when asked, as a new PNG file, then asks the Operator to store it.
 */
export const confirmed = async (
  drawing: Drawn,
  label: string,
  previewPath: string | undefined,
): Promise<Result<Drawn, Rejection>> => {
  const shown = await preview(drawing.svg);
  process.stderr.write(`${shown.text}\n`);
  const written =
    previewPath === undefined
      ? ok(undefined)
      : andThen(newFileAt(previewPath), (path) =>
          saved(shown.png, path, { previewOf: label }),
        );
  return andThenAsync(written, async () => {
    const answer = await answerTo(
      `Store this as the handwritten signature "${label}"? [y/N] `,
    );
    return /^y(es)?$/i.test(answer.trim())
      ? ok(drawing)
      : err({ kind: "not_confirmed" });
  });
};
