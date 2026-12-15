import { invariant } from "es-toolkit";

/** The attachment name a Verifier sees for the embedded proof. */
export const PROOF_FILE = "paper-vault-proof.json";

const latin1 = new TextDecoder("latin1");
const ascii = new TextEncoder();

/** Enough of the end of a Body to hold its trailer, which pdf-lib writes in well under this. */
const TAIL_BYTES = 1024;
const STREAM_END = "\nendstream\nendobj\n";

type Trailer = {
  readonly size: number;
  readonly root: string;
  readonly info: string | undefined;
  readonly xref: number;
};

const tailOf = (bytes: Uint8Array): string =>
  latin1.decode(bytes.subarray(Math.max(0, bytes.length - TAIL_BYTES)));

const lastStartxref = (tail: string): number | undefined => {
  const found = /^startxref\s+(\d+)/.exec(
    tail.slice(Math.max(0, tail.lastIndexOf("startxref"))),
  )?.[1];
  return found === undefined ? undefined : Number(found);
};

const trailerOf = (body: Uint8Array): Trailer | undefined => {
  const tail = tailOf(body);
  const dictionary = tail.slice(Math.max(0, tail.lastIndexOf("trailer")));
  const size = /\/Size\s+(\d+)/.exec(dictionary)?.[1];
  const root = /\/Root\s+(\d+\s+\d+\s+R)/.exec(dictionary)?.[1];
  const info = /\/Info\s+(\d+\s+\d+\s+R)/.exec(dictionary)?.[1];
  const xref = lastStartxref(tail);
  return size === undefined || root === undefined || xref === undefined
    ? undefined
    : { size: Number(size), root, info, xref };
};

const concat = (parts: readonly Uint8Array[]): Uint8Array => {
  const joined = new Uint8Array(
    parts.reduce((total, part) => total + part.length, 0),
  );
  parts.reduce((at, part) => {
    joined.set(part, at);
    return at + part.length;
  }, 0);
  return joined;
};

/**
 * Appends an incremental update that defines the one object the Body
 * reserved for the proof, number `/Size` of the Body's trailer, as an
 * EmbeddedFile stream holding `proof`. Throws when `body` has no classic
 * trailer, which a Body from composeBody always has.
 */
export const embedProof = (body: Uint8Array, proof: Uint8Array): Uint8Array => {
  const trailer = trailerOf(body);
  invariant(
    trailer !== undefined,
    "embedProof: the body has no classic PDF trailer",
  );

  const object = `\n${trailer.size} 0 obj\n<< /Type /EmbeddedFile /Subtype /application#2Fjson /Params << /Size ${proof.length} >> /Length ${proof.length} >>\nstream\n`;
  const objectAt = body.length + 1;
  const xrefAt = body.length + object.length + proof.length + STREAM_END.length;
  const info = trailer.info === undefined ? "" : ` /Info ${trailer.info}`;
  const update = [
    STREAM_END,
    `xref\n${trailer.size} 1\n${String(objectAt).padStart(10, "0")} 00000 n\r\n`,
    `trailer\n<< /Size ${trailer.size + 1} /Root ${trailer.root}${info} /Prev ${trailer.xref} >>\n`,
    `startxref\n${xrefAt}\n%%EOF\n`,
  ].join("");
  return concat([body, ascii.encode(object), proof, ascii.encode(update)]);
};

type Added = { readonly number: string; readonly at: number };

/** The one object the last incremental update of a file adds: its number and where it starts. */
const addedObject = (file: Uint8Array): Added | undefined => {
  const xref = lastStartxref(tailOf(file));
  const [, number, offset] =
    xref === undefined
      ? []
      : (/^xref\s+(\d+)\s+1\s+(\d{10}) 00000 n/.exec(
          latin1.decode(file.subarray(xref, xref + 64)),
        ) ?? []);
  return number === undefined || offset === undefined
    ? undefined
    : { number, at: Number(offset) };
};

const embeddedFileIn = (
  file: Uint8Array,
  { number, at }: Added,
): Uint8Array | undefined => {
  const header = new RegExp(
    `^${number} 0 obj\\s*<<([\\s\\S]*?)>>\\s*stream\\r?\\n`,
  ).exec(latin1.decode(file.subarray(at, at + 512)));
  const dictionary = header?.[1] ?? "";
  const length = /\/Length\s+(\d+)/.exec(dictionary)?.[1];
  const start = at + (header?.[0].length ?? 0);
  const end = start + Number(length);
  const holdsIt =
    header !== null &&
    length !== undefined &&
    /\/Type\s*\/EmbeddedFile\b/.test(dictionary) &&
    end <= file.length;
  return holdsIt ? file.slice(start, end) : undefined;
};

/** The proof an issued PDF embeds, read by its `/Length`, or undefined when the file has none. */
export const extractProof = (file: Uint8Array): Uint8Array | undefined => {
  const added = addedObject(file);
  return added && embeddedFileIn(file, added);
};
