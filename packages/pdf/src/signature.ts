import type { PDFDocument } from "@cantoo/pdf-lib";
import { PDFHexString, PDFName, PDFRef, PDFString } from "@cantoo/pdf-lib";
import { invariant } from "es-toolkit";

/** Room for the vault's certificate and signature: with a name of 64 Thai characters they take 1,300 bytes. */
const SIGNATURE_BYTES = 2048;
// `<`, the signature in hex, and `>`: the one part of the file it does not cover.
const CONTENTS_WIDTH = 2 * SIGNATURE_BYTES + 2;
const BYTE_RANGE_WIDTH = 40;

/** Enough of the end of a PDF to hold its trailer, which is well under this. */
const TAIL_BYTES = 1024;

const latin1 = new TextDecoder("latin1");
const ascii = new TextEncoder();

/** Marks the whole PDF as certified, with no change allowed after (ISO 32000-1, 12.8.2.2). */
const CERTIFIES =
  "[<< /Type /SigRef /TransformMethod /DocMDP /TransformParams << /Type /TransformParams /P 1 /V /1.2 >> >>]";

/**
 * Adds the field the PDF signature goes in, which shows nothing on the page,
 * and points it at an object number one past every object of the Body. That
 * number is the trailer's `/Size`, and signPdf defines it later. Every other
 * object must already be registered, so this runs after the last flush.
 */
export const reserveSignature = (doc: PDFDocument): void => {
  const { context } = doc;
  const [page] = doc.getPages();
  invariant(page !== undefined, "A Body has a page");
  const field = context.obj({
    Type: "Annot",
    Subtype: "Widget",
    FT: "Sig",
    T: PDFString.of("Paper Vault"),
    Rect: [0, 0, 0, 0],
    // Print and Locked, the flags of a field nobody fills in.
    F: 132,
    P: page.ref,
  });
  const ref = context.register(field);
  const signature = PDFRef.of(context.largestObjectNumber + 1);
  field.set(PDFName.of("V"), signature);
  page.node.set(PDFName.of("Annots"), context.obj([ref]));
  doc.catalog.set(
    PDFName.of("AcroForm"),
    context.obj({ Fields: [ref], SigFlags: 3 }),
  );
  doc.catalog.set(PDFName.of("Perms"), context.obj({ DocMDP: signature }));
};

type Trailer = {
  readonly size: number;
  readonly root: string;
  readonly info: string;
  readonly xref: number;
};

const tailOf = (bytes: Uint8Array): string =>
  latin1.decode(bytes.subarray(Math.max(0, bytes.length - TAIL_BYTES)));

const TRAILER =
  /trailer\s*<<\s*\/Size (?<size>\d+)\s*\/Root (?<root>\d+ 0 R)\s*\/Info (?<info>\d+ 0 R)\s*>>\s*startxref\s+(?<xref>\d+)\s+%%EOF\s*$/;

const trailerOf = (body: Uint8Array): Trailer => {
  const { size, root, info, xref } = TRAILER.exec(tailOf(body))?.groups ?? {};
  invariant(
    root !== undefined && info !== undefined,
    "composeBody writes one classic trailer",
  );
  return { size: Number(size), root, info, xref: Number(xref) };
};

/**
 * Appends an incremental update that holds the one object the Body reserved:
 * the signature dictionary of a PAdES signature over every byte but the
 * signature itself. The Digital seal goes with it, for a Verifier to read.
 */
export const signPdf = (
  body: Uint8Array,
  by: {
    readonly name: string;
    readonly signedAt: string;
    readonly digitalSeal: string;
    /** Gives the CMS signature over the bytes. */
    readonly sign: (signedBytes: Uint8Array) => Uint8Array;
  },
): Uint8Array => {
  const { size, root, info, xref } = trailerOf(body);
  const opening = [
    `\n${size} 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /ETSI.CAdES.detached`,
    `/Name ${PDFHexString.fromText(by.name).toString()}`,
    `/M ${PDFString.fromDate(new Date(by.signedAt)).toString()}`,
    `/Reference ${CERTIFIES}`,
    `/PVLT_DigitalSeal (${by.digitalSeal})`,
    "/ByteRange ",
  ].join(" ");
  const contentsKey = " /Contents ";
  const contentsAt =
    body.length + opening.length + BYTE_RANGE_WIDTH + contentsKey.length;
  const objectEnd = " >>\nendobj\n";
  const closing = [
    objectEnd,
    `xref\n${size} 1\n${String(body.length + 1).padStart(10, "0")} 00000 n\r\n`,
    `trailer\n<< /Size ${size + 1} /Root ${root} /Info ${info} /Prev ${xref} >>\n`,
    `startxref\n${contentsAt + CONTENTS_WIDTH + objectEnd.length}\n%%EOF\n`,
  ].join("");
  const byteRange = `[0 ${contentsAt} ${contentsAt + CONTENTS_WIDTH} ${closing.length}]`;
  const before = Buffer.concat([
    body,
    ascii.encode(
      `${opening}${byteRange.padEnd(BYTE_RANGE_WIDTH)}${contentsKey}`,
    ),
  ]);
  const after = ascii.encode(closing);
  const signature = by.sign(Buffer.concat([before, after]));
  invariant(
    signature.length <= SIGNATURE_BYTES,
    "The signature takes more than the space kept for it",
  );
  const contents = Buffer.from(signature)
    .toString("hex")
    .padEnd(2 * SIGNATURE_BYTES, "0");
  return new Uint8Array(
    Buffer.concat([before, ascii.encode(`<${contents}>`), after]),
  );
};

/** From the Digital seal to the end of the file, byte for byte what signPdf writes. */
const SIGNATURE =
  /\/PVLT_DigitalSeal \((?<digitalSeal>[\w.-]+)\) \/ByteRange \[0 (?<start>\d+) (?<resume>\d+) (?<rest>\d+)\] *\/Contents (?<contents><[\da-f]+>)(?<closing> >>\nendobj\nxref\n\d+ 1\n\d{10} 00000 n\r\ntrailer\n<< \/Size \d+ \/Root \d+ 0 R \/Info \d+ 0 R \/Prev \d+ >>\nstartxref\n\d+\n%%EOF\n)/g;

type PdfSignature = {
  /** The CMS signature, and the zeros that fill the space kept for it. */
  readonly contents: Uint8Array;
  /** The bytes on both sides of it, which it covers. */
  readonly signedBytes: Uint8Array;
  /** Whether those are all the file holds, with nothing added after them. */
  readonly coversFile: boolean;
  readonly digitalSeal: string;
};

/**
 * The last PDF signature a vault put in a file, or undefined when it holds
 * none. A Body may hold a deposited PDF, and a hostile one can hold the text
 * of a signature for someone to move the real one into. So a signature counts
 * only where its `/ByteRange` names exactly the bytes around it, up to the
 * end of what signPdf writes, and it covers the file only if that ends there.
 */
export const pdfSignatureIn = (file: Uint8Array): PdfSignature | undefined => {
  const found = [...latin1.decode(file).matchAll(SIGNATURE)]
    .map(({ 0: match, index, groups }) => {
      const { digitalSeal = "", contents = "", closing = "" } = groups ?? {};
      const end = index + match.length;
      const resume = end - closing.length;
      const start = resume - contents.length;
      const inPlace =
        Number(groups?.start) === start &&
        Number(groups?.resume) === resume &&
        Number(groups?.rest) === closing.length;
      return { digitalSeal, contents, start, resume, end, inPlace };
    })
    .findLast(({ inPlace }) => inPlace);
  return (
    found && {
      digitalSeal: found.digitalSeal,
      contents: new Uint8Array(Buffer.from(found.contents.slice(1, -1), "hex")),
      signedBytes: Buffer.concat([
        file.subarray(0, found.start),
        file.subarray(found.resume, found.end),
      ]),
      coversFile: found.end === file.length,
    }
  );
};
