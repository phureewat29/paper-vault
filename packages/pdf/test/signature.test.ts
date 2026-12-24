import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
} from "@cantoo/pdf-lib";

import { composeBody, pdfSignatureIn, signPdf } from "../src/index.ts";
import { card, copyOf, DIGITAL_SEAL, scan } from "./samples.ts";

const utf8 = new TextEncoder();
/** Stands in for the vault's signature: it changes with every byte it covers. */
const signatureOver = (bytes: Uint8Array): Uint8Array =>
  new Uint8Array(createHash("sha256").update(bytes).digest());

const body = await composeBody(copyOf([scan("png", card(120))]));
const signedBy = (name: string, bytes = body.bytes): Uint8Array =>
  signPdf(bytes, {
    name,
    signedAt: "2026-12-16T03:00:00.000Z",
    digitalSeal: DIGITAL_SEAL,
    sign: signatureOver,
  });
const issued = signedBy("ภูรีวัฒน์ (A)");

/** What a Verifier does with the signature it finds. */
const verifies = (file: Uint8Array): boolean => {
  const found = pdfSignatureIn(file);
  const padded = new Uint8Array(2048);
  padded.set(found === undefined ? [] : signatureOver(found.signedBytes));
  return (
    found?.coversFile === true && Buffer.from(padded).equals(found.contents)
  );
};

const flipped = (file: Uint8Array, at: number): Uint8Array => {
  const copy = file.slice();
  copy[at] = (copy[at] ?? 0) ^ 0x01;
  return copy;
};

describe("signPdf", () => {
  test("only appends: the issued PDF starts with the Body", () => {
    assert.ok(issued.length > body.bytes.length);
    assert.deepEqual(issued.subarray(0, body.bytes.length), body.bytes);
  });

  test("gives the same bytes for the same inputs", () => {
    assert.deepEqual(signedBy("ภูรีวัฒน์ (A)"), issued);
  });
});

describe("pdfSignatureIn", () => {
  test("finds none where the space kept for the signature was made wider or narrower", () => {
    const close = new TextDecoder("latin1")
      .decode(issued)
      .lastIndexOf("> >>\nendobj");
    const before = issued.subarray(0, close);
    const rest = issued.subarray(close);
    [
      [...before, ...utf8.encode("0"), ...rest],
      [...before, ...utf8.encode("00"), ...rest],
      [...before.subarray(0, -2), ...rest],
    ].forEach((bytes) =>
      assert.equal(pdfSignatureIn(new Uint8Array(bytes)), undefined),
    );
  });

  test("returns the Digital seal, and a signature over the rest of the file", () => {
    assert.equal(pdfSignatureIn(issued)?.digitalSeal, DIGITAL_SEAL);
    assert.ok(verifies(issued));
  });

  test("finds the signature of a file that someone added to, which it no longer covers", () => {
    const longer = new Uint8Array([...issued, ...utf8.encode("\nadded")]);
    assert.deepEqual(pdfSignatureIn(longer), {
      ...pdfSignatureIn(issued),
      coversFile: false,
    });
  });

  test("a signature moved into the text of one that a deposited PDF held covers no file", () => {
    const width = 4098;
    const closing =
      " >>\nendobj\nxref\n9 1\n0000000001 00000 n\r\ntrailer\n<< /Size 10 /Root 1 0 R /Info 2 0 R /Prev 9 >>\nstartxref\n9\n%%EOF\n";
    /** The text a hostile document holds, up to where the signature is to go, `at` bytes in. */
    const planted = (at: number, rest: number) =>
      `%/PVLT_DigitalSeal (planted) /ByteRange [0 ${at} ${at + width} ${rest}] /Contents `;
    const forged = (rest: number, after: string) => {
      const at = planted(10, rest).length;
      const text = utf8.encode(planted(at, rest) + after);
      const file = signedBy("A", new Uint8Array([...text, ...body.bytes]));
      const cut = new TextDecoder("latin1")
        .decode(file)
        .search(/<[\da-f]{4096}>/);
      const moved = new Uint8Array([
        ...file.subarray(0, at),
        ...file.subarray(cut, cut + width),
        ...file.subarray(at, cut),
        ...file.subarray(cut + width),
      ]);
      return { moved, toTheEnd: moved.length - at - width };
    };
    const { toTheEnd } = forged(10000, "");
    const whole = forged(toTheEnd, "");
    assert.equal(whole.toTheEnd, toTheEnd, "its /ByteRange adds up");
    assert.equal(pdfSignatureIn(whole.moved), undefined);
    assert.equal(
      pdfSignatureIn(forged(closing.length, closing).moved)?.coversFile,
      false,
    );
  });

  test("finds none where the signature was moved from its place", () => {
    const moved = new Uint8Array([...utf8.encode("%"), ...issued]);
    assert.equal(pdfSignatureIn(moved), undefined);
  });

  test("finds nothing in a bare Body, random bytes or an empty array", () => {
    const random = Uint8Array.from(
      { length: 4096 },
      (_, index) => (index * 7919 + 13) % 251,
    );
    [
      body.bytes,
      random,
      new Uint8Array(),
      utf8.encode("startxref\n999999\n%%EOF"),
    ].forEach((file) => assert.equal(pdfSignatureIn(file), undefined));
  });

  test("never throws on any cut of an issued PDF", () => {
    Array.from({ length: 600 }, (_, back) => issued.length - back).forEach(
      (length) =>
        assert.doesNotThrow(() => pdfSignatureIn(issued.subarray(0, length))),
    );
  });
});

describe("a Verifier holding the signature against the file", () => {
  test("rejects every changed byte of the update and sampled bytes of the Body", () => {
    const update = Array.from(
      { length: issued.length - body.bytes.length },
      (_, index) => body.bytes.length + index,
    );
    const sampled = Array.from(
      { length: Math.ceil(body.bytes.length / 997) },
      (_, index) => index * 997,
    );
    [...sampled, ...update].forEach((at) => {
      assert.equal(verifies(flipped(issued, at)), false, `byte ${at}`);
    });
  });

  test("rejects any byte added after the end", () => {
    ["\n", " ", "\0"].forEach((extra) => {
      const longer = new Uint8Array([...issued, ...utf8.encode(extra)]);
      assert.equal(verifies(longer), false);
    });
  });
});

describe("the issued PDF", () => {
  test("holds a certifying PAdES signature that covers all but itself", async () => {
    const doc = await PDFDocument.load(issued, { updateMetadata: false });
    const signature = doc.catalog
      .lookup(PDFName.of("Perms"), PDFDict)
      .lookup(PDFName.of("DocMDP"), PDFDict);
    const field = doc.catalog
      .lookup(PDFName.of("AcroForm"), PDFDict)
      .lookup(PDFName.of("Fields"), PDFArray)
      .lookup(0, PDFDict);
    assert.equal(doc.getPageCount(), body.pageCount);
    assert.equal(field.lookup(PDFName.of("V"), PDFDict), signature);
    assert.equal(
      signature.lookup(PDFName.of("SubFilter"), PDFName).decodeText(),
      "ETSI.CAdES.detached",
    );
    assert.equal(
      signature.lookup(PDFName.of("Name"), PDFHexString).decodeText(),
      "ภูรีวัฒน์ (A)",
    );
    const [start = 0, before = 0, end = 0, rest = 0] = signature
      .lookup(PDFName.of("ByteRange"), PDFArray)
      .asArray()
      .map((number) => Number(number.toString()));
    assert.equal(start, 0);
    assert.equal(end + rest, issued.length);
    assert.match(
      new TextDecoder("latin1").decode(issued.subarray(before, end)),
      /^<[\da-f]+>$/,
    );
  });

  const qpdf = spawnSync("qpdf", ["--version"]).status === 0;
  const folder = mkdtemp(join(tmpdir(), "paper-vault-pdf-"));
  after(async () => rm(await folder, { recursive: true, force: true }));

  test(
    "passes qpdf --check",
    { skip: !qpdf && "qpdf is not installed" },
    async () => {
      const file = join(await folder, "issued.pdf");
      await writeFile(file, issued);
      const check = spawnSync("qpdf", ["--check", file], { encoding: "utf8" });
      assert.equal(check.status, 0, check.stdout + check.stderr);
      assert.match(check.stdout, /No syntax or stream encoding errors/);
    },
  );
});
