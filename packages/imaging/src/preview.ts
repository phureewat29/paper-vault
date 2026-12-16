import sharp from "sharp";

const COLUMNS = 72;
const PNG_WIDTH = 1200;
/** A thin stroke shrunk to a few columns turns light grey; this keeps it showing. */
const INK_BELOW = 200;

/** Upper and lower half of one character cell, by whether each half holds ink. */
const HALVES: Readonly<Record<string, string>> = {
  "00": " ",
  "10": "▀",
  "01": "▄",
  "11": "█",
};

/** Draws an SVG black on white, as a PNG `PNG_WIDTH` wide and as text for a terminal in half-block characters, two rows of dots a line. */
export const preview = async (
  svg: string,
): Promise<{ readonly png: Uint8Array; readonly text: string }> => {
  const drawn = sharp(Buffer.from(svg), { density: 144 }).flatten({
    background: "#ffffff",
  });
  const png = await drawn
    .clone()
    .resize({ width: PNG_WIDTH, fit: "inside", withoutEnlargement: true })
    .png()
    .toBuffer();
  const { width, height } = await sharp(png).metadata();
  const rows = Math.max(2, 2 * Math.round(((height / width) * COLUMNS) / 2));
  const dots = await drawn
    .clone()
    .resize({ width: COLUMNS, height: rows, fit: "fill" })
    .greyscale()
    .raw()
    .toBuffer();
  const inkAt = (x: number, y: number) =>
    (dots[y * COLUMNS + x] ?? 255) < INK_BELOW ? "1" : "0";
  const text = Array.from({ length: rows / 2 }, (_, line) =>
    Array.from(
      { length: COLUMNS },
      (_, x) => HALVES[inkAt(x, 2 * line) + inkAt(x, 2 * line + 1)] ?? " ",
    )
      .join("")
      .trimEnd(),
  ).join("\n");
  return { png: new Uint8Array(png), text };
};
