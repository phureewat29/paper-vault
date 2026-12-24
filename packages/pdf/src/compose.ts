import type { PDFOperator, PDFPage } from "@cantoo/pdf-lib";
import {
  concatTransformationMatrix,
  drawObject,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRef,
  PDFString,
  popGraphicsState,
  pushGraphicsState,
} from "@cantoo/pdf-lib";
import { invariant, zip } from "es-toolkit";
import * as fontkit from "fontkit";

import type { Format, Ink, StatementDraft } from "@paper-vault/validators";

import type {
  Box,
  Matrix,
  Orientation,
  Original,
  Placed,
  Portrait,
} from "./layout.ts";
import type { Overlay } from "./overlay.ts";
import { exifOrientation } from "./exif.ts";
import { footerOps, footerTopOf, jetBrainsMono, MONO, qrOf } from "./footer.ts";
import { sarabun } from "./glyphs.ts";
import {
  A4,
  around,
  certificationArea,
  contentAbove,
  copyMatrices,
  orientationOfRotation,
  pointsOf,
  sheetsOf,
  tiltedOnto,
  upright,
} from "./layout.ts";
import { overlayOf } from "./overlay.ts";
import { PROOF_FILE } from "./proof.ts";

export type SourceFile = {
  readonly format: Format;
  readonly content: Uint8Array;
  /**
   * How wide the Side an image shows really is. A scan has no such width:
   * a PDF page has its own size, and an image fills the sheet.
   */
  readonly realWidthMm: number | undefined;
  /** The side of the image that shows the holder's face, to keep it clear of writing. */
  readonly portrait: Portrait | undefined;
};

export type CertifiedCopy = {
  readonly statement: StatementDraft;
  readonly source: readonly SourceFile[];
  readonly ink: Ink | undefined;
  readonly principalName: string;
  /** The IANA zone the Caption's date is written in. */
  readonly timeZone: string;
  /** The bytes of the Digital seal, for the Footer's QR code. */
  readonly digitalSeal: Uint8Array;
};

type Body = { readonly bytes: Uint8Array; readonly pageCount: number };

/** A page or image of the source, embedded as an XObject. */
type SourcePage = Original & {
  readonly ref: PDFRef;
  readonly orientation: Orientation;
  readonly portrait: Portrait | undefined;
  /** Maps the XObject's own space onto the unit square, where an image already is. */
  readonly toUnitSquare: Matrix;
};

const PRODUCER = "Paper Vault";

/** How far ink may reach past the overlay's measured box: glyph overhangs and the pen's width. */
const INK_BLEED = 12;

const imagePage = (
  image: {
    readonly ref: PDFRef;
    readonly width: number;
    readonly height: number;
  },
  orientation: Orientation,
  { realWidthMm, portrait }: SourceFile,
): SourcePage => {
  const shown = upright(image, orientation);
  const scale =
    realWidthMm === undefined ? 1 : pointsOf(realWidthMm) / shown.width;
  return {
    ref: image.ref,
    size: { width: shown.width * scale, height: shown.height * scale },
    real: realWidthMm !== undefined,
    shares: realWidthMm !== undefined,
    orientation,
    portrait,
    toUnitSquare: [1, 0, 0, 1, 0, 0],
  };
};

const cropBoxOf = (page: PDFPage) => {
  const box = page.getCropBox();
  return {
    left: Math.min(box.x, box.x + box.width),
    bottom: Math.min(box.y, box.y + box.height),
    right: Math.max(box.x, box.x + box.width),
    top: Math.max(box.y, box.y + box.height),
  };
};

const embedPdf = async (
  doc: PDFDocument,
  content: Uint8Array,
): Promise<readonly SourcePage[]> => {
  const source = await PDFDocument.load(content, { updateMetadata: false });
  const pages = source.getPages();
  // A blank page may have no content stream, and pdf-lib embeds only a page that has one.
  pages
    .filter(({ node }) => node.Contents() === undefined)
    .forEach(({ node }) => {
      const blank = source.context.stream("");
      node.set(PDFName.Contents, source.context.register(blank));
    });
  const embedded = await doc.embedPages(pages, pages.map(cropBoxOf));
  return zip(embedded, pages).map(([page, original]) => {
    const orientation = orientationOfRotation(original.getRotation().angle);
    return {
      ref: page.ref,
      size: upright(page, orientation),
      real: true,
      shares: false,
      orientation,
      portrait: undefined,
      toUnitSquare: [1 / page.width, 0, 0, 1 / page.height, 0, 0],
    };
  });
};

/** Embeds every page of one file. Throws when the file cannot be read, which `inspect` rules out first. */
export const embedFile = async (
  doc: PDFDocument,
  file: SourceFile,
): Promise<readonly SourcePage[]> => {
  const embedders: Record<Format, () => Promise<readonly SourcePage[]>> = {
    png: async () => [imagePage(await doc.embedPng(file.content), 1, file)],
    jpeg: async () => [
      imagePage(
        await doc.embedJpg(file.content),
        exifOrientation(file.content),
        file,
      ),
    ],
    pdf: () => embedPdf(doc, file.content),
  };
  return embedders[file.format]();
};

/** The issue date as YYYY-MM-DD on the calendar of `timeZone`. */
export const issueDate = (issuedAt: string, timeZone: string): string => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    calendar: "gregory",
    numberingSystem: "latn",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(issuedAt));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((found) => found.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
};

const XOBJECTS = { overlay: "Overlay", footer: "Footer" } as const;

const copyName = (index: number): string => `Copy${index + 1}`;

const sheetOps = (
  copies: readonly Placed<SourcePage>[],
  overlay: Overlay,
  content: Box,
): readonly PDFOperator[] => [
  ...copies.flatMap(({ original, box }, index) => [
    pushGraphicsState(),
    ...[...copyMatrices(box, original.orientation), original.toUnitSquare].map(
      (matrix) => concatTransformationMatrix(...matrix),
    ),
    drawObject(copyName(index)),
    popGraphicsState(),
  ]),
  pushGraphicsState(),
  concatTransformationMatrix(
    ...tiltedOnto(
      overlay,
      certificationArea(
        around(copies.map((copy) => copy.box)),
        copies.find((copy) => copy.original.portrait)?.original.portrait,
        content,
      ),
      content,
    ),
  ),
  drawObject(XOBJECTS.overlay),
  popGraphicsState(),
  drawObject(XOBJECTS.footer),
];

/**
 * Names the proof attachment and points it at an object number one past
 * every object of the Body, which the Body leaves undefined. That number is
 * the trailer's `/Size`, and embedProof defines it later. Every other object
 * must already be registered, so this runs after the last flush.
 */
const reserveProof = (doc: PDFDocument): void => {
  const { context } = doc;
  const embeddedFile = context.obj({});
  const filespec = context.register(
    context.obj({
      Type: "Filespec",
      F: PDFString.of(PROOF_FILE),
      UF: PDFHexString.fromText(PROOF_FILE),
      EF: embeddedFile,
    }),
  );
  doc.catalog.set(
    PDFName.of("Names"),
    context.obj({
      EmbeddedFiles: { Names: [PDFString.of(PROOF_FILE), filespec] },
    }),
  );
  embeddedFile.set(PDFName.of("F"), PDFRef.of(context.largestObjectNumber + 1));
};

/** Composes the Body. The same copy always gives the same bytes: no clock, no randomness. */
export const composeBody = async (copy: CertifiedCopy): Promise<Body> => {
  const { statement } = copy;
  const font = await sarabun();
  const doc = await PDFDocument.create({ updateMetadata: false });
  const sources = (
    await Promise.all(copy.source.map((file) => embedFile(doc, file)))
  ).flat();
  invariant(sources.length > 0, "composeBody: the source has no pages");

  const overlay = overlayOf(font, {
    overlayLines: statement.overlayLines,
    ink: copy.ink,
    caption: [
      `(${copy.principalName})`,
      issueDate(statement.issuedAt, copy.timeZone),
    ],
  });
  const half = {
    x: overlay.width / 2 + INK_BLEED,
    y: overlay.height / 2 + INK_BLEED,
  };
  const overlayRef = doc.context.register(
    doc.context.formXObject([...overlay.ops], {
      BBox: [-half.x, -half.y, half.x, half.y],
    }),
  );
  doc.registerFontkit(fontkit);
  const mono = await doc.embedFont(await jetBrainsMono(), { subset: true });
  const qr = qrOf(copy.digitalSeal);
  const footerTop = footerTopOf(qr);
  const content = contentAbove(footerTop);
  const footerRef = doc.context.register(
    doc.context.formXObject(
      [...footerOps(statement, qr, (text) => mono.encodeText(text))],
      {
        BBox: [0, 0, A4.width, footerTop],
        Resources: { Font: { [MONO]: mono.ref } },
      },
    ),
  );

  const sheets = sheetsOf(sources, content);
  sheets.forEach((copies) => {
    const page = doc.addPage([A4.width, A4.height]);
    copies.forEach(({ original }, index) => {
      page.node.setXObject(PDFName.of(copyName(index)), original.ref);
    });
    page.node.setXObject(PDFName.of(XOBJECTS.overlay), overlayRef);
    page.node.setXObject(PDFName.of(XOBJECTS.footer), footerRef);
    page.pushOperators(...sheetOps(copies, overlay, content));
  });

  const issued = new Date(statement.issuedAt);
  doc.setProducer(PRODUCER);
  doc.setCreator(PRODUCER);
  doc.setCreationDate(issued);
  doc.setModificationDate(issued);
  await doc.flush();
  reserveProof(doc);
  const bytes = await doc.save({
    useObjectStreams: false,
    addDefaultPage: false,
    updateFieldAppearances: false,
  });
  return { bytes, pageCount: sheets.length };
};
