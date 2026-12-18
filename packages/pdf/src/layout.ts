/** `[a, b, c, d, e, f]` of a PDF `cm` operator. */
export type Matrix = readonly [number, number, number, number, number, number];

export type Size = { readonly width: number; readonly height: number };

export type Box = Size & { readonly x: number; readonly y: number };

/** The EXIF orientation values: how a stored image must turn to stand upright. */
export type Orientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export const A4: Size = { width: 595.28, height: 841.89 };

export const MARGIN = 36;

// 4.2 mm of paper between the copy and the Footer's QR code.
const FOOTER_GAP = 12;

/** The sheet inside its margins and above the Footer, whose height its Digital seal sets. */
export const contentAbove = (footerTop: number): Box => ({
  x: MARGIN,
  y: footerTop + FOOTER_GAP,
  width: A4.width - 2 * MARGIN,
  height: A4.height - MARGIN - footerTop - FOOTER_GAP,
});

// cos and sin of 18°, written out so no trig function runs and the bytes never drift.
const TILT = { cos: 0.951057, sin: 0.309017 } as const;

/** Each orientation as a map of the unit square onto itself, from stored to upright. */
const UPRIGHT: Record<Orientation, Matrix> = {
  1: [1, 0, 0, 1, 0, 0],
  2: [-1, 0, 0, 1, 1, 0],
  3: [-1, 0, 0, -1, 1, 1],
  4: [1, 0, 0, -1, 0, 1],
  5: [0, -1, -1, 0, 1, 1],
  6: [0, -1, 1, 0, 0, 1],
  7: [0, 1, 1, 0, 0, 0],
  8: [0, 1, -1, 0, 1, 0],
};

const PAGE_ROTATION: Partial<Record<number, Orientation>> = {
  0: 1,
  90: 6,
  180: 3,
  270: 8,
};

export const isOrientation = (value: number): value is Orientation =>
  Number.isInteger(value) && value >= 1 && value <= 8;

/** A PDF page's `/Rotate` turns it clockwise for display, as EXIF 6, 3 and 8 do. */
export const orientationOfRotation = (degrees: number): Orientation =>
  PAGE_ROTATION[((degrees % 360) + 360) % 360] ?? 1;

const turnsSideways = (orientation: Orientation): boolean => orientation >= 5;

/** The size a stored page or image shows at once turned upright. */
export const upright = (
  { width, height }: Size,
  orientation: Orientation,
): Size =>
  turnsSideways(orientation)
    ? { width: height, height: width }
    : { width, height };

const POINTS_PER_MM = 72 / 25.4;

export const pointsOf = (mm: number): number => mm * POINTS_PER_MM;

const SIDE_GAP = pointsOf(10);

export type Original = {
  /** In points when `real`. Otherwise only its proportions count. */
  readonly size: Size;
  readonly real: boolean;
  /** A Side shares its sheet with the Sides that fit under it. A page of a scan has a sheet to itself. */
  readonly shares: boolean;
};

export type Placed<T> = { readonly original: T; readonly box: Box };

type Stack<T> = {
  readonly copies: readonly { readonly original: T; readonly size: Size }[];
  readonly open: boolean;
};

/**
 * A copy is the size of its original, as a photocopier at 100% makes it,
 * and smaller only when the content area is. An original of unknown size
 * fills the content area.
 */
export const copySize = ({ size, real }: Original, content: Box): Size => {
  const fills = Math.min(
    content.width / size.width,
    content.height / size.height,
  );
  const scale = real ? Math.min(1, fills) : fills;
  return { width: size.width * scale, height: size.height * scale };
};

const heightOf = (sizes: readonly Size[]): number =>
  sizes.reduce((sum, size) => sum + size.height, 0) +
  SIDE_GAP * (sizes.length - 1);

const place = <T>({ copies }: Stack<T>, content: Box): readonly Placed<T>[] => {
  const sizes = copies.map((copy) => copy.size);
  const middle = Math.max(content.height / 3, heightOf(sizes) / 2);
  const top = content.y + content.height - middle + heightOf(sizes) / 2;
  return copies.map(({ original, size }, index) => ({
    original,
    box: {
      x: content.x + (content.width - size.width) / 2,
      y: top - heightOf(sizes.slice(0, index + 1)),
      width: size.width,
      height: size.height,
    },
  }));
};

/**
 * Lays the copies out sheet by sheet, in order: Sides stacked top to
 * bottom while they fit, each centred across the sheet. The middle of a
 * stack sits a third of the way down the content area, or lower when the
 * stack is too tall for that.
 */
export const sheetsOf = <T extends Original>(
  originals: readonly T[],
  content: Box,
): readonly (readonly Placed<T>[])[] =>
  originals
    .reduce<readonly Stack<T>[]>((stacks, original) => {
      const copy = { original, size: copySize(original, content) };
      const last = stacks.at(-1);
      const joins =
        last?.open === true &&
        original.shares &&
        heightOf([...last.copies.map((held) => held.size), copy.size]) <=
          content.height;
      return joins
        ? [...stacks.slice(0, -1), { ...last, copies: [...last.copies, copy] }]
        : [...stacks, { copies: [copy], open: original.shares }];
    }, [])
    .map((stack) => place(stack, content));

export const around = (boxes: readonly Box[]): Box => {
  const left = Math.min(...boxes.map((box) => box.x));
  const bottom = Math.min(...boxes.map((box) => box.y));
  return {
    x: left,
    y: bottom,
    width: Math.max(...boxes.map((box) => box.x + box.width)) - left,
    height: Math.max(...boxes.map((box) => box.y + box.height)) - bottom,
  };
};

/**
 * The `cm` operators, in the order they are written, that draw an XObject
 * whose content fills the unit square upright into `box`.
 */
export const copyMatrices = (
  box: Box,
  orientation: Orientation,
): readonly Matrix[] => [
  [box.width, 0, 0, box.height, box.x, box.y],
  UPRIGHT[orientation],
];

/** The side of a copy that shows its holder's face. */
export type Portrait = "left" | "right";

/** How much of a copy's width the certification crosses when the copy shows a face. */
const CROSSED = 0.55;

/** The certification is not squeezed narrower than this, so it stays readable beside a small original. */
const NARROWEST = 200;

/** The part of the copies that `crossed` covers on the side away from the face, with as much paper beside it, as far as the content area goes. */
const AWAY_FROM: Readonly<
  Record<Portrait, (copies: Box, crossed: number, content: Box) => Box>
> = {
  right: (copies, crossed, content) => {
    const beside = Math.min(crossed, copies.x - content.x);
    return { ...copies, x: copies.x - beside, width: crossed + beside };
  },
  left: (copies, crossed, content) => {
    const edge = copies.x + copies.width;
    const beside = Math.min(crossed, content.x + content.width - edge);
    return { ...copies, x: edge - crossed, width: crossed + beside };
  },
};

/**
 * Where the certification lies on a sheet: across the copies, or, when
 * one shows a face, across the part away from the face and out over the
 * paper beside it.
 */
export const certificationArea = (
  copies: Box,
  portrait: Portrait | undefined,
  content: Box,
): Box =>
  portrait === undefined
    ? copies
    : AWAY_FROM[portrait](copies, copies.width * CROSSED, content);

const within = (centre: number, half: number, low: number, high: number) =>
  Math.min(Math.max(centre, low + half), high - half);

/**
 * Turns a block centred on the origin by the tilt, shrinks it to the
 * width of `area` and to the content area, and centres it on `area`,
 * moved only as far as keeps it inside the content area.
 */
export const tiltedOnto = (block: Size, area: Box, content: Box): Matrix => {
  const width = block.width * TILT.cos + block.height * TILT.sin;
  const height = block.width * TILT.sin + block.height * TILT.cos;
  const scale = Math.min(
    1,
    Math.max(area.width, NARROWEST) / width,
    content.width / width,
    content.height / height,
  );
  return [
    scale * TILT.cos,
    scale * TILT.sin,
    -scale * TILT.sin,
    scale * TILT.cos,
    within(
      area.x + area.width / 2,
      (scale * width) / 2,
      content.x,
      content.x + content.width,
    ),
    within(
      area.y + area.height / 2,
      (scale * height) / 2,
      content.y,
      content.y + content.height,
    ),
  ];
};

/** Rounds to 1/100 pt, which no printer resolves, to keep content streams short. */
export const round = (value: number): number => Math.round(value * 100) / 100;
