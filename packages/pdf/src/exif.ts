import type { Orientation } from "./layout.ts";
import { isOrientation } from "./layout.ts";

const ORIENTATION_TAG = 0x0112;
const START_OF_SCAN = 0xda;
const APP1 = 0xe1;
const EXIF_HEADER = [0x45, 0x78, 0x69, 0x66, 0, 0];

/** Exif sits right after SOI, or after a JFIF segment, so a long walk means there is none. */
const MAX_SEGMENTS = 16;

type Reader = {
  readonly u16: (at: number) => number | undefined;
  readonly u32: (at: number) => number | undefined;
};

const readerOf = (tiff: Uint8Array, littleEndian: boolean): Reader => {
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  return {
    u16: (at) =>
      at >= 0 && at + 2 <= view.byteLength
        ? view.getUint16(at, littleEndian)
        : undefined,
    u32: (at) =>
      at >= 0 && at + 4 <= view.byteLength
        ? view.getUint32(at, littleEndian)
        : undefined,
  };
};

/** A TIFF block opens with its byte order: `II` for little-endian, `MM` for big-endian. */
const LITTLE_ENDIAN: Readonly<Record<string, boolean>> = {
  II: true,
  MM: false,
};

const orientationInDirectory = (
  read: Reader,
  directory: number,
): Orientation => {
  const entry = Array.from(
    { length: read.u16(directory) ?? 0 },
    (_, index) => directory + 2 + index * 12,
  ).find((at) => read.u16(at) === ORIENTATION_TAG);
  const value = entry === undefined ? undefined : read.u16(entry + 8);
  return value !== undefined && isOrientation(value) ? value : 1;
};

/** The orientation tag in the first directory of a TIFF block, which is what an Exif segment holds. */
const orientationInTiff = (tiff: Uint8Array): Orientation => {
  const littleEndian =
    LITTLE_ENDIAN[String.fromCharCode(tiff[0] ?? 0, tiff[1] ?? 0)];
  const read =
    littleEndian === undefined ? undefined : readerOf(tiff, littleEndian);
  const directory = read?.u32(4);
  return read === undefined || directory === undefined
    ? 1
    : orientationInDirectory(read, directory);
};

type Segment = { readonly marker: number; readonly data: Uint8Array };

const isExif = ({ marker, data }: Segment): boolean =>
  marker === APP1 && EXIF_HEADER.every((byte, index) => data[index] === byte);

/** The segments of a JPEG from `at` up to its image data, and no more than `most` of them. */
const segmentsFrom = (
  jpeg: Uint8Array,
  at: number,
  most: number,
): readonly Segment[] => {
  const marker = jpeg[at + 1];
  const length = ((jpeg[at + 2] ?? 0) << 8) | (jpeg[at + 3] ?? 0);
  return most === 0 ||
    jpeg[at] !== 0xff ||
    marker === undefined ||
    marker === START_OF_SCAN ||
    length < 2
    ? []
    : [
        { marker, data: jpeg.subarray(at + 4, at + 2 + length) },
        ...segmentsFrom(jpeg, at + 2 + length, most - 1),
      ];
};

/** The EXIF orientation of a JPEG, or 1 (already upright) when it has none or it cannot be read. */
export const exifOrientation = (jpeg: Uint8Array): Orientation => {
  const isJpeg = jpeg[0] === 0xff && jpeg[1] === 0xd8;
  const exif = (isJpeg ? segmentsFrom(jpeg, 2, MAX_SEGMENTS) : []).find(isExif);
  return exif === undefined
    ? 1
    : orientationInTiff(exif.data.subarray(EXIF_HEADER.length));
};
