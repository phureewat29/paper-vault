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
  PDFName,
  PDFStream,
  PDFString,
} from "@cantoo/pdf-lib";

import { composeBody, embedProof, extractProof } from "../src/index.ts";
import { card, copyOf, scan } from "./samples.ts";

const utf8 = new TextEncoder();
const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

const body = await composeBody(copyOf([scan("png", card(120))]));
const bodyHash = sha256(body.bytes);
const proof = utf8.encode(
  JSON.stringify({
    proof: { v: 1, attestation: "a".repeat(86) },
    statement: { v: 1 },
  }),
);
/** The Body with `bytes` for its proof. */
const issuedWith = (bytes: Uint8Array): Uint8Array =>
  embedProof(body.bytes, bytes) ?? assert.fail("a Body takes a proof");

const issued = issuedWith(proof);

/** What a Verifier does with a file whose Statement names the Body's hash and size. */
const unmodified = (file: Uint8Array): boolean => {
  const prefix = file.subarray(0, body.bytes.length);
  const extracted = extractProof(file);
  const again = extracted && embedProof(prefix, extracted);
  return (
    sha256(prefix) === bodyHash &&
    extracted !== undefined &&
    Buffer.from(extracted).equals(proof) &&
    again !== undefined &&
    Buffer.from(again).equals(file)
  );
};

const flipped = (file: Uint8Array, at: number): Uint8Array => {
  const copy = file.slice();
  copy[at] = (copy[at] ?? 0) ^ 0x01;
  return copy;
};

describe("embedProof", () => {
  test("only appends: the issued PDF starts with the Body", () => {
    assert.ok(issued.length > body.bytes.length);
    assert.deepEqual(issued.subarray(0, body.bytes.length), body.bytes);
  });

  test("gives the same bytes for the same inputs", () => {
    assert.deepEqual(embedProof(body.bytes, proof), issued);
  });

  test("gives nothing for bytes that have no PDF trailer", () => {
    assert.equal(embedProof(utf8.encode("not a pdf"), proof), undefined);
  });
});

describe("extractProof", () => {
  const awkward = [
    utf8.encode(""),
    utf8.encode("endstream\nendobj\n%%EOF\nstartxref\n0\n%%EOF"),
    utf8.encode("trailer\n<< /Size 1 >>\nxref\n0 1\n"),
    Uint8Array.from({ length: 256 }, (_, byte) => byte),
    utf8.encode('{"overlay":"สำเนาถูกต้อง"}'),
  ];

  test("returns exactly the embedded bytes, whatever they hold", () => {
    awkward.forEach((bytes) => {
      assert.deepEqual(extractProof(issuedWith(bytes)), bytes);
    });
    assert.deepEqual(extractProof(issued), proof);
  });

  test("finds nothing in a bare Body, random bytes or an empty array", () => {
    const random = Uint8Array.from(
      { length: 4096 },
      (_, index) => (index * 7919 + 13) % 251,
    );
    assert.equal(extractProof(body.bytes), undefined);
    assert.equal(extractProof(random), undefined);
    assert.equal(extractProof(new Uint8Array()), undefined);
    assert.equal(
      extractProof(utf8.encode("startxref\n999999\n%%EOF")),
      undefined,
    );
  });

  test("never throws on any cut of an issued PDF", () => {
    const cuts = Array.from({ length: 600 }, (_, back) => issued.length - back);
    cuts.forEach((length) => {
      assert.doesNotThrow(() => extractProof(issued.subarray(0, length)));
    });
  });
});

describe("a Verifier re-embedding the extracted proof", () => {
  test("accepts the issued PDF as it is", () => {
    assert.ok(unmodified(issued));
  });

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
      assert.equal(unmodified(flipped(issued, at)), false, `byte ${at}`);
    });
  });

  test("rejects any byte added after the end", () => {
    [utf8.encode("\n"), utf8.encode(" "), Uint8Array.of(0)].forEach((extra) => {
      const longer = new Uint8Array([...issued, ...extra]);
      assert.equal(unmodified(longer), false);
    });
  });
});

describe("the issued PDF", () => {
  test("loads with the Body's pages and holds the proof as an attachment", async () => {
    const doc = await PDFDocument.load(issued, { updateMetadata: false });
    assert.equal(doc.getPageCount(), body.pageCount);
    const files = doc.catalog
      .lookup(PDFName.of("Names"), PDFDict)
      .lookup(PDFName.of("EmbeddedFiles"), PDFDict)
      .lookup(PDFName.of("Names"), PDFArray);
    assert.equal(
      files.lookup(0, PDFString).decodeText(),
      "paper-vault-proof.json",
    );
    const stream = files
      .lookup(1, PDFDict)
      .lookup(PDFName.of("EF"), PDFDict)
      .lookup(PDFName.of("F"), PDFStream);
    assert.deepEqual(stream.getContents(), proof);
    assert.equal(
      stream.dict.lookup(PDFName.of("Subtype"), PDFName).decodeText(),
      "application/json",
    );
  });

  const qpdf = spawnSync("qpdf", ["--version"]).status === 0;
  const folder = mkdtemp(join(tmpdir(), "paper-vault-pdf-"));
  after(async () => rm(await folder, { recursive: true, force: true }));

  test(
    "passes qpdf --check, as the Body does",
    { skip: !qpdf && "qpdf is not installed" },
    async () => {
      const files = {
        body: join(await folder, "body.pdf"),
        issued: join(await folder, "issued.pdf"),
      };
      await writeFile(files.body, body.bytes);
      await writeFile(files.issued, issued);
      [files.body, files.issued].forEach((file) => {
        const check = spawnSync("qpdf", ["--check", file], {
          encoding: "utf8",
        });
        assert.equal(check.status, 0, check.stdout + check.stderr);
        assert.match(check.stdout, /No syntax or stream encoding errors/);
      });
      const shown = spawnSync("qpdf", [
        "--show-attachment=paper-vault-proof.json",
        files.issued,
      ]);
      assert.deepEqual(new Uint8Array(shown.stdout), proof);
    },
  );
});
