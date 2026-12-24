import { invariant } from "es-toolkit";

import type { QuarterTurns } from "./orientation.ts";
import type { Quad } from "./quad.ts";
import type { Raster, Window } from "./raster.ts";
import { cornersOf } from "./corners.ts";
import { isHeic } from "./heic.ts";
import { evened } from "./light.ts";
import { QUARTER_TURNS, turnsOf } from "./orientation.ts";
import {
  apart,
  lengthOf,
  proportionsOf,
  rectangle,
  renumbered,
} from "./quad.ts";
import { decode, encoded, windowOf } from "./raster.ts";
import { isBlurry } from "./sharpness.ts";
import { standsOut } from "./surroundings.ts";
import { flattened } from "./warp.ts";

/** A side of an original: its real size, how far, as a share, its proportions may be from that, and whether it is a page of paper, whose light may be evened out. */
export type RealSide = {
  readonly widthMm: number;
  readonly heightMm: number;
  readonly allowance: number;
  readonly paper: boolean;
};

/** A page out of a picture: cut out flat and upright, or the picture as it came, which shows nothing else and stands upright. */
export type SheetRectification =
  | { readonly condition: "rectified"; readonly content: Uint8Array }
  | { readonly condition: "as_it_came" }
  | { readonly condition: "unreadable" };

/** A side out of a picture, or why not. */
export type SideRectification =
  | SheetRectification
  | { readonly condition: "not_found" }
  | {
      readonly condition: "low_resolution";
      readonly dpi: number;
      readonly minimumDpi: number;
    }
  | { readonly condition: "blurry" };

/** Below this, a card's smallest print, about 1.5 mm high, is a few pixels tall. */
const MINIMUM_DPI = 150;
const OUTPUT_DPI = 300;
/** Larger than any side needs at 300 dpi, a title deed's 360 mm included. */
const PHOTO_EDGE = 4800;
/** A sheet of A4 at 300 dpi: how large a page of unknown size is kept. */
const SHEET_EDGE = 3508;
/** How far the proportions a quad shows may be from the side's, for the error in its corners. */
const QUAD_ALLOWANCE = 0.08;
/** How near a page's corners are to the picture's when the picture is cut to its edges. */
const FULL_BLEED = 0.04;
const PREVIEW_EDGE = 640;
const SMALLEST_SEARCHED = 512;
/** Keeps the preview of a long strip large enough to enlarge. */
const PREVIEW_SHORT_EDGE = 64;

/** A page in a picture: its corners from the top left as the photo shows it, and its width over its height that way. */
type Page = { readonly quad: Quad; readonly proportions: number };

const pageAt = (photo: Raster, quad: Quad): Page => ({
  quad,
  proportions: proportionsOf(
    quad,
    [photo.width / 2, photo.height / 2],
    Math.max(photo.width, photo.height),
  ),
});

const movedBy = (quad: Quad, { left, top }: Window): Quad => {
  const [[ax, ay], [bx, by], [cx, cy], [dx, dy]] = quad;
  return [
    [ax + left, ay + top],
    [bx + left, by + top],
    [cx + left, cy + top],
    [dx + left, dy + top],
  ];
};

const wholeOf = ({ width, height }: Raster): Page => ({
  quad: rectangle(width, height),
  proportions: width / height,
});

const near = (proportions: number, real: number, allowance: number): boolean =>
  Math.abs(proportions / real - 1) <= allowance;

/** The quarter turns after which a page of these proportions may be the side: a card is never upright on its short edge. */
const turnsTo = (
  proportions: number,
  { widthMm, heightMm }: RealSide,
  allowance: number,
): readonly QuarterTurns[] => {
  const real = widthMm / heightMm;
  return QUARTER_TURNS.filter((turns) =>
    near(turns % 2 === 0 ? proportions : 1 / proportions, real, allowance),
  );
};

/** The page with its corners renumbered from its own top left, unless it stands no way the side can. */
const upright = async (
  photo: Raster,
  { quad, proportions }: Page,
  possible: readonly QuarterTurns[],
): Promise<
  { readonly page: Page; readonly turns: QuarterTurns } | undefined
> => {
  const by = PREVIEW_EDGE / Math.max(proportions, 1);
  const preview = await flattened(
    photo,
    quad,
    Math.max(Math.round(proportions * by), PREVIEW_SHORT_EDGE),
    Math.max(Math.round(by), PREVIEW_SHORT_EDGE),
  );
  const turns = await turnsOf(preview, possible);
  if (turns === undefined) return undefined;
  return {
    page: {
      quad: renumbered(quad, turns),
      proportions: turns % 2 === 0 ? proportions : 1 / proportions,
    },
    turns,
  };
};

/** The resolution the photo holds the side at: the least, over its four edges, of pixels per inch of the real edge. */
const dpiOf = ([tl, tr, br, bl]: Quad, real: RealSide): number =>
  25.4 *
  Math.min(
    lengthOf(tl, tr) / real.widthMm,
    lengthOf(bl, br) / real.widthMm,
    lengthOf(tl, bl) / real.heightMm,
    lengthOf(tr, br) / real.heightMm,
  );

const cutToSize = async (
  photo: Raster,
  { quad }: Page,
  real: RealSide,
): Promise<SideRectification> => {
  const held = dpiOf(quad, real);
  if (held < MINIMUM_DPI)
    return {
      condition: "low_resolution",
      dpi: Math.floor(held),
      minimumDpi: MINIMUM_DPI,
    };
  const dpi = Math.min(OUTPUT_DPI, held);
  const side = await flattened(
    photo,
    quad,
    Math.round((real.widthMm / 25.4) * dpi),
    Math.round((real.heightMm / 25.4) * dpi),
  );
  if (await isBlurry(side, dpi)) return { condition: "blurry" };
  return {
    condition: "rectified",
    content: await encoded(real.paper ? await evened(side) : side),
  };
};

/** The page at the size the photo holds it. */
const cutAsHeld = async (
  photo: Raster,
  { quad, proportions }: Page,
  paper: boolean,
): Promise<SheetRectification> => {
  const [tl, tr, br, bl] = quad;
  const held = Math.max(
    lengthOf(tl, tr),
    lengthOf(bl, br),
    lengthOf(tl, bl) * proportions,
    lengthOf(tr, br) * proportions,
  );
  const width = Math.min(held, SHEET_EDGE * Math.min(proportions, 1));
  const sheet = await flattened(
    photo,
    quad,
    Math.round(width),
    Math.round(width / proportions),
  );
  return {
    condition: "rectified",
    content: await encoded(paper ? await evened(sheet) : sheet),
  };
};

/** A picture that shows the page and nothing else, upright. Nothing can copy a HEIC onto paper, so that one is kept as JPEG. */
const keptWhole = async (
  picture: Uint8Array,
  photo: Raster,
): Promise<SheetRectification> =>
  isHeic(picture)
    ? { condition: "rectified", content: await encoded(photo) }
    : { condition: "as_it_came" };

/** The page in a photo, unless it fills the picture. */
const pageIn = async (photo: Raster): Promise<Page | undefined> => {
  const quad = await cornersOf(photo);
  return quad && apart(wholeOf(photo).quad, quad) > FULL_BLEED
    ? pageAt(photo, quad)
    : undefined;
};

/** Half the photo across and down, at nine places a quarter apart. A smaller photo already fits a model whole. */
const windowsOf = ({ width, height }: Raster): readonly Window[] =>
  Math.min(width, height) < SMALLEST_SEARCHED
    ? []
    : [0, 1, 2].flatMap((row) =>
        [0, 1, 2].map((column) => ({
          left: Math.floor((column * width) / 4),
          top: Math.floor((row * height) / 4),
          width: Math.floor(width / 2),
          height: Math.floor(height / 2),
        })),
      );

type Candidate = {
  readonly page: Page;
  readonly possible: readonly QuarterTurns[];
};

/**
 * The side as a photo shows it: in the whole photo, or else in a part of
 * it, since the models see a photo at 256 pixels and miss a card that takes
 * less than a fifth of its width.
 */
const candidateIn = async (
  photo: Raster,
  real: RealSide,
): Promise<Candidate | undefined> => {
  const allowance = Math.max(real.allowance, QUAD_ALLOWANCE);
  const fitting = (page: Page | undefined): Candidate | undefined => {
    const possible = page ? turnsTo(page.proportions, real, allowance) : [];
    return page && possible.length > 0 ? { page, possible } : undefined;
  };
  const whole = fitting(await pageIn(photo));
  const mayBeCut =
    turnsTo(wholeOf(photo).proportions, real, real.allowance).length > 0;
  // Of a picture that may be the side itself, what is found may be a table printed on it.
  if (mayBeCut)
    return whole && standsOut(photo, whole.page.quad) ? whole : undefined;
  return (
    whole ??
    windowsOf(photo).reduce<Promise<Candidate | undefined>>(
      async (earlier, window) => {
        const found = await earlier;
        if (found !== undefined) return found;
        const quad = await cornersOf(await windowOf(photo, window));
        return fitting(quad && pageAt(photo, movedBy(quad, window)));
      },
      Promise.resolve(undefined),
    )
  );
};

/**
 * Finds one side of an original in a picture by its real proportions,
 * whichever way round, and cuts it out flat and upright at 300 dpi or what
 * the photo holds, as JPEG without metadata. A picture that is the side
 * already, cut to its edges, is kept as it came.
 */
export const rectifySide = async (
  picture: Uint8Array,
  real: RealSide,
): Promise<SideRectification> => {
  const photo = await decode(picture, PHOTO_EDGE);
  if (photo === undefined) return { condition: "unreadable" };
  const found = await candidateIn(photo, real);
  if (found !== undefined) {
    const standing = await upright(photo, found.page, found.possible);
    return standing === undefined
      ? { condition: "not_found" }
      : cutToSize(photo, standing.page, real);
  }
  const whole = wholeOf(photo);
  const asWhole = turnsTo(whole.proportions, real, real.allowance);
  if (asWhole.length === 0) return { condition: "not_found" };
  const standing = await upright(photo, whole, asWhole);
  if (standing === undefined) return { condition: "not_found" };
  const { page, turns } = standing;
  return turns === 0
    ? keptWhole(picture, photo)
    : cutAsHeld(photo, page, real.paper);
};

/**
 * Finds a sheet of unknown size in a picture and cuts it out flat and
 * upright, as JPEG without metadata. A picture in which no sheet stands out
 * from what is around it is taken to be the sheet.
 */
export const rectifySheet = async (
  picture: Uint8Array,
): Promise<SheetRectification> => {
  const photo = await decode(picture, PHOTO_EDGE);
  if (photo === undefined) return { condition: "unreadable" };
  const found = await pageIn(photo);
  const cut = found && standsOut(photo, found.quad) ? found : undefined;
  const standing = await upright(photo, cut ?? wholeOf(photo), QUARTER_TURNS);
  invariant(standing !== undefined, "A sheet may stand any way");
  const { page, turns } = standing;
  return cut === undefined && turns === 0
    ? keptWhole(picture, photo)
    : cutAsHeld(photo, page, true);
};
