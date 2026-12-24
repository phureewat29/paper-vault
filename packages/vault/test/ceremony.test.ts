import type { OutgoingHttpHeaders } from "node:http";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { Agent, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, suite, test } from "node:test";
import { crc32, deflateSync, inflateSync } from "node:zlib";

import { appRouter } from "@paper-vault/api";
import { registerAgentKey, revokeAgentKey } from "@paper-vault/core/access";
import { recentEntries, verifyLedger } from "@paper-vault/core/audit";
import {
  capture,
  deposit,
  removeHandwrittenSignature,
} from "@paper-vault/core/custody";
import { finalize, prepare } from "@paper-vault/core/issuance";
import { err } from "@paper-vault/core/result";
import {
  verifyOffline,
  verifyWithRegistry,
} from "@paper-vault/core/verification";
import {
  generateKeyPair,
  hash,
  hashInput,
  mintNonce,
  signAttestation,
  signRequest,
} from "@paper-vault/crypto";
import { createAgentClient } from "@paper-vault/sdk";
import {
  Attestation,
  instantOf,
  SIGNED_REQUEST_HEADERS,
} from "@paper-vault/validators";

import {
  createVaultHome,
  offlinePorts,
  openVault,
  serve,
} from "../src/index.ts";

const chunk = (type: string, data: Uint8Array): Buffer => {
  const typed = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const framed = Buffer.alloc(typed.length + 8);
  framed.writeUInt32BE(data.length, 0);
  typed.copy(framed, 4);
  framed.writeUInt32BE(crc32(typed), typed.length + 4);
  return framed;
};

const greyPng = (
  width: number,
  height: number,
  greyAt: (x: number, y: number) => number,
): Uint8Array => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.writeUInt8(8, 8);
  // Each row starts with filter type 0, then one byte per pixel.
  const rows = Uint8Array.from({ length: (width + 1) * height }, (_, at) => {
    const x = (at % (width + 1)) - 1;
    return x < 0 ? 0 : greyAt(x, Math.floor(at / (width + 1)));
  });
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(rows)),
      chunk("IEND", new Uint8Array()),
    ]),
  );
};

/** A black PNG of this many pixels, as an image cropped to an original would be. */
const png = (width: number, height: number): Uint8Array =>
  greyPng(width, height, () => 0);

/** A photo of a light card, 700 pixels wide, lying square on a dark table. */
const CARD_PHOTO = greyPng(1200, 900, (x, y) =>
  x >= 250 && x < 950 && y >= 230 && y < 671 ? 228 : 46,
);
const FRONT = png(856, 540);
const BACK = png(428, 270);
const OPERATOR = { kind: "operator" } as const;
const NAME = "Phureewat A";

const home = mkdtempSync(join(tmpdir(), "paper-vault-"));
assert.ok(createVaultHome(home, NAME).ok);
const opened = openVault(home);
assert.ok(opened.ok);
const vault = opened.value;
const { ports } = vault;
const { server, url } = await serve(ports, { host: "127.0.0.1", port: 0 });

const deposited = await deposit(ports.custody)(OPERATOR, {
  kind: "driving_license",
  label: "Driving licence",
  contents: [FRONT, BACK],
});
assert.ok(deposited.ok);
const document = deposited.value;
const captured = capture(ports.custody)(OPERATOR, {
  label: "everyday",
  drawing: {
    via: "pad",
    paths: [
      [
        [0, 10],
        [20, 0],
        [40, 14],
        [60, 2],
      ],
    ],
  },
});
assert.ok(captured.ok);

const enrol = (name: string) => {
  const keys = generateKeyPair();
  const registered = registerAgentKey(ports.access)({
    name,
    publicKey: keys.publicKey,
  });
  assert.ok(registered.ok);
  return {
    keys,
    keyId: registered.value.keyId,
    client: createAgentClient({ url, privateKey: keys.privateKey }),
  };
};
const trusted = enrol("trusted");
const second = enrol("second");

const signedHeaders = (path: string, input: unknown) => {
  const signed = {
    keyId: trusted.keyId,
    timestamp: instantOf(Date.now()),
    nonce: mintNonce(),
  };
  return {
    [SIGNED_REQUEST_HEADERS.keyId]: signed.keyId,
    [SIGNED_REQUEST_HEADERS.timestamp]: signed.timestamp,
    [SIGNED_REQUEST_HEADERS.nonce]: signed.nonce,
    [SIGNED_REQUEST_HEADERS.signature]: signRequest(
      { ...signed, path, inputHash: hashInput(input) },
      trusted.keys.privateKey,
    ),
  };
};
const whoamiWith = async (headers: Record<string, string>) => {
  const response = await fetch(`${url}/access.whoami`, { headers });
  return { status: response.status, body: await response.text() };
};
const failedChecks = (verdict: {
  checks: { name: string; passed: boolean }[];
}) =>
  verdict.checks.filter((check) => !check.passed).map((check) => check.name);
/**
 * A 300 dpi scan of the QR code that a printer puts on paper from an issued
 * PDF: the Footer's rectangles, read from its content stream, 4 pixels a
 * module, black on white.
 */
const scannedQr = (file: Uint8Array): Uint8Array => {
  const text = Buffer.from(file).toString("latin1");
  const start =
    text.indexOf("stream\n", text.search(/\/BBox \[ 0 0 595\.28 [\d.]+ \]/)) +
    7;
  const ops = inflateSync(
    file.subarray(start, text.indexOf("\nendstream", start)),
  ).toString("latin1");
  const rects = [
    ...ops.matchAll(/([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) re/g),
  ].map((found) => found.slice(1, 5).map(Number));
  const module = Math.min(...rects.map(([, , , height = 0]) => height));
  const left = Math.min(...rects.map(([x = 0]) => x));
  const top = Math.max(...rects.map(([, y = 0]) => y)) + module;
  const size = Math.round(
    (top - Math.min(...rects.map(([, y = 0]) => y))) / module,
  );
  const dark = new Set(
    rects.flatMap(([x = 0, y = 0, width = 0]) =>
      Array.from(
        { length: Math.round(width / module) },
        (_, at) =>
          `${Math.round((top - y) / module) - 1},${Math.round((x - left) / module) + at}`,
      ),
    ),
  );
  const quiet = 4;
  const side = (size + 2 * quiet) * 4;
  return greyPng(side, side, (x, y) =>
    dark.has(`${Math.floor(y / 4) - quiet},${Math.floor(x / 4) - quiet}`)
      ? 0
      : 255,
  );
};
const certify = async (given: object = {}) => {
  const certified = await trusted.client.certify({
    sourceDocumentId: document.id,
    purpose: "เปิดบัญชีธนาคาร",
    handwrittenSignature: captured.value.id,
    ...given,
  });
  assert.ok(certified.ok, JSON.stringify(certified));
  return certified.value;
};

after(() => {
  server.close();
  vault.close();
  rmSync(home, { recursive: true, force: true });
});

suite("access", () => {
  test("no route registers or revokes an agent key, or captures or removes a handwritten signature", () => {
    assert.deepEqual(Object.keys(appRouter._def.procedures).sort(), [
      "access.whoami",
      "custody.deposit",
      "custody.handwrittenSignatures",
      "custody.sourceDocuments",
      "issuance.export",
      "issuance.finalize",
      "issuance.list",
      "issuance.prepare",
      "issuance.read",
      "issuance.revoke",
      "verification.verify",
    ]);
  });

  test("an agent learns who it is, and which vault it talks to and whose it is", async () => {
    const me = await trusted.client.whoami();
    assert.ok(me.ok);
    assert.equal(me.value.keyId, trusted.keyId);
    assert.equal(me.value.vault.keyId, vault.vaultKeyId);
    assert.equal(me.value.principalName, NAME);
    assert.equal(
      me.value.timeZone,
      new Intl.DateTimeFormat().resolvedOptions().timeZone,
    );
    assert.deepEqual(me.value.defaultCertification, [
      "สำเนาถูกต้อง",
      "ใช้สำหรับ {purpose} เท่านั้น",
      "ยื่นต่อ {recipient} เท่านั้น",
      "ใช้ได้ถึง {expiresAt} น.",
      "ห้ามนำไปใช้เพื่อการอื่น",
    ]);
  });

  test("a body over the limit is refused, and its socket takes the next request", async () => {
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const sent = (
      method: string,
      path: string,
      headers: OutgoingHttpHeaders,
      body?: Buffer,
    ) =>
      new Promise<{ status?: number; socket?: number }>((resolve, reject) => {
        const request = httpRequest(
          new URL(path, url),
          { method, agent, headers },
          (response) => {
            // Taken now: once the response ends, the agent holds the socket and the response no longer does.
            const socket = response.socket.localPort;
            response.resume();
            response.once("end", () => {
              resolve({ status: response.statusCode, socket });
            });
          },
        );
        request.once("error", reject);
        request.end(body);
      });
    const oversized = Buffer.alloc(41 * 1024 * 1024, "x");
    const refusedThenAnswered = async (framing: OutgoingHttpHeaders) => {
      const refused = await sent(
        "POST",
        "/custody.deposit",
        { "content-type": "application/json", ...framing },
        oversized,
      );
      const next = await sent("GET", "/access.whoami", {});
      return [refused.status, next.status, next.socket === refused.socket];
    };
    assert.deepEqual(
      await refusedThenAnswered({ "content-length": oversized.length }),
      [413, 401, true],
    );
    assert.deepEqual(
      await refusedThenAnswered({ "transfer-encoding": "chunked" }),
      [413, 401, true],
      "a body sent in chunks, of no declared length",
    );
    agent.destroy();
    assert.deepEqual(
      await trusted.client.deposit({
        kind: "other",
        label: "Scan",
        contents: [new Uint8Array(31 * 1024 * 1024)],
      }),
      err({ kind: "too_large" }),
      "the SDK reads the refusal as the vault's",
    );
  });

  test("a request that came in through Tailscale Funnel is refused, signed or not", async () => {
    const funnelled = await whoamiWith({
      ...signedHeaders("access.whoami", undefined),
      "Tailscale-Funnel-Request": "?1",
    });
    assert.equal(funnelled.status, 403);
    assert.match(funnelled.body, /"rejection":\{"kind":"funnel_refused"/);
  });

  test("a request is refused unsigned, altered, or sent a second time", async () => {
    const unsigned = await whoamiWith({});
    assert.equal(unsigned.status, 401);
    assert.match(unsigned.body, /unsigned_request/);

    const forOtherPath = await whoamiWith(
      signedHeaders("issuance.list", undefined),
    );
    assert.equal(forOtherPath.status, 401);
    assert.match(forOtherPath.body, /signature_invalid/);

    const forOtherInput = await whoamiWith(
      signedHeaders("access.whoami", { issuanceId: "x" }),
    );
    assert.match(forOtherInput.body, /signature_invalid/);

    const headers = signedHeaders("access.whoami", undefined);
    assert.equal((await whoamiWith(headers)).status, 200);
    const replayed = await whoamiWith(headers);
    assert.equal(replayed.status, 401);
    assert.match(replayed.body, /nonce_reused/);
  });

  test("every registered key opens the whole vault, but only the key that prepared an issuance finalizes it", async () => {
    const documents = await second.client.listSourceDocuments();
    assert.ok(documents.ok);
    assert.deepEqual(
      documents.value.map(({ id }) => id),
      [document.id],
    );
    const { issuance } = await certify();
    const listed = await second.client.listIssuances();
    assert.ok(listed.ok);
    assert.deepEqual(
      listed.value.map(({ id }) => id),
      [issuance.id],
    );
    const statement = await prepare(ports.issuance)(
      { keyId: trusted.keyId, publicKey: trusted.keys.publicKey },
      {
        sourceDocumentId: document.id,
        purpose: "x",
        handwrittenSignature: "none",
      },
    );
    assert.ok(statement.ok);
    assert.deepEqual(
      await finalize(ports.issuance)(
        { keyId: second.keyId, publicKey: second.keys.publicKey },
        {
          issuanceId: statement.value.issuanceId,
          attestation: signAttestation(statement.value, second.keys.privateKey),
        },
      ),
      err({ kind: "not_the_preparing_agent" }),
    );
  });
});

suite("custody", () => {
  test("each image of a card is filed as its next side", () => {
    assert.deepEqual(
      document.files.map((file) => [file.side, file.format, file.contentHash]),
      [
        ["front", "png", hash(FRONT)],
        ["back", "png", hash(BACK)],
      ],
    );
    assert.equal(
      document.contentHash,
      hash(new TextEncoder().encode(hash(FRONT) + hash(BACK))),
    );
  });

  test("an agent deposits a source document, and lists never carry contents", async () => {
    const page = png(250, 176);
    const added = await trusted.client.deposit({
      kind: "passport",
      label: "Passport",
      contents: [page],
    });
    assert.ok(added.ok);
    assert.deepEqual(added.value.files, [
      {
        side: "data_page",
        format: "png",
        contentHash: hash(page),
        sizeBytes: page.byteLength,
      },
    ]);

    const listed = await trusted.client.listSourceDocuments();
    assert.ok(listed.ok);
    assert.equal(listed.value.length, 2);
    assert.deepEqual(Object.keys(listed.value[0] ?? {}).sort(), [
      "contentHash",
      "depositedAt",
      "files",
      "id",
      "kind",
      "label",
    ]);
    assert.deepEqual(
      listed.value.map((held) => held.files.map((file) => file.side)),
      [["front", "back"], ["data_page"]],
    );
    assert.deepEqual(Object.keys(listed.value[0]?.files[0] ?? {}).sort(), [
      "contentHash",
      "format",
      "side",
      "sizeBytes",
    ]);

    const signatures = await trusted.client.listHandwrittenSignatures();
    assert.ok(signatures.ok);
    assert.deepEqual(Object.keys(signatures.value[0] ?? {}).sort(), [
      "capturedAt",
      "hash",
      "id",
      "label",
    ]);
  });

  test("a file that is not PNG, JPEG or PDF is refused", async () => {
    const refused = await trusted.client.deposit({
      kind: "other",
      label: "Notes",
      contents: [new TextEncoder().encode("plain text")],
    });
    assert.deepEqual(refused, err({ kind: "unsupported_format", file: 0 }));
  });

  test("a photo of a side is rectified, and names the photo it came from", async () => {
    const rectified = await trusted.client.deposit({
      kind: "national_id",
      label: "ID card",
      contents: [CARD_PHOTO],
    });
    assert.ok(rectified.ok);
    const [front] = rectified.value.files;
    assert.equal(front?.side, "front");
    assert.equal(front.format, "jpeg");
    assert.equal(front.rectifiedFrom, hash(CARD_PHOTO));
    assert.notEqual(front.contentHash, hash(CARD_PHOTO));
  });

  test("a photo in which the vault finds no side is refused, naming the side and its real size", async () => {
    const offered = (
      kind: "national_id" | "passport" | "other",
      contents: readonly Uint8Array[],
    ) =>
      trusted.client.deposit({
        kind,
        label: "Offered",
        contents,
      });

    assert.deepEqual(
      await offered("national_id", [png(400, 300)]),
      err({
        kind: "side_not_found",
        file: 0,
        side: "front",
        widthMm: 85.6,
        heightMm: 53.98,
      }),
    );
    assert.deepEqual(
      await offered("passport", [png(250, 176), png(250, 176)]),
      err({ kind: "too_many_files", sides: ["data_page"] }),
    );
    const tooMany = await offered("national_id", [FRONT, BACK, BACK]);
    assert.equal(!tooMany.ok && tooMany.error.kind, "invalid_input");

    const whole = await offered("other", [png(400, 300)]);
    assert.ok(whole.ok);
    assert.deepEqual(
      whole.value.files.map((file) => file.side),
      ["scan"],
    );
    const held = await trusted.client.listSourceDocuments();
    assert.equal(held.ok && held.value.length, 4);
  });

  test("contents are sealed in the database", () => {
    const stored = Buffer.concat(
      readdirSync(home)
        .filter((name) => name.startsWith("vault.db"))
        .map((name) => readFileSync(join(home, name))),
    );
    assert.equal(stored.includes(Buffer.from(document.contentHash)), true);
    assert.equal(stored.includes(Buffer.from(FRONT.subarray(0, 24))), false);
    assert.equal(stored.includes(Buffer.from('"strokes"')), false);
  });
});

suite("issuance and verification", () => {
  test("certify yields a finalized issuance and one PDF that verifies from the file alone", async () => {
    const { issuance, outboxPath, content } = await certify();
    assert.equal(issuance.status, "finalized");
    assert.deepEqual(content, new Uint8Array(readFileSync(outboxPath)));
    assert.deepEqual(issuance.statement.overlayLines, [
      "สำเนาถูกต้อง",
      "ใช้สำหรับ เปิดบัญชีธนาคาร เท่านั้น",
      "ห้ามนำไปใช้เพื่อการอื่น",
    ]);
    assert.equal(
      issuance.statement.handwrittenSignature?.id,
      captured.value.id,
    );
    assert.equal(issuance.statement.sourceDocumentHash, document.contentHash);
    assert.equal(
      issuance.statement.body.pageCount,
      1,
      "both sides of the card share one sheet",
    );

    const file = new Uint8Array(readFileSync(outboxPath));
    assert.equal(
      hash(file.subarray(0, issuance.statement.body.sizeBytes)),
      issuance.statement.body.hash,
    );
    assert.deepEqual(await verifyOffline(offlinePorts)(file), {
      valid: true,
      issuanceId: issuance.id,
      vaultKeyId: vault.vaultKeyId,
      checks: [
        { name: "proof_well_formed", passed: true },
        { name: "file_unmodified", passed: true },
        { name: "attestation_valid", passed: true },
        { name: "countersignature_valid", passed: true },
        { name: "not_expired", passed: true },
      ],
    });
    const verdict = await trusted.client.verify(file);
    assert.ok(verdict.ok);
    assert.equal(verdict.value.valid, true);
    assert.equal(verdict.value.checks.length, 10);
  });

  test("any change to the file fails offline verification", async () => {
    const { outboxPath, issuance } = await certify({
      handwrittenSignature: "none",
    });
    const file = new Uint8Array(readFileSync(outboxPath));
    const flipped = (index: number) =>
      file.map((byte, at) => (at === index ? byte ^ 1 : byte));

    assert.equal(issuance.statement.handwrittenSignature, undefined);
    const verify = verifyOffline(offlinePorts);
    assert.deepEqual(failedChecks(await verify(flipped(200))), [
      "file_unmodified",
    ]);
    // The Body's trailer is among them: without it, no proof can go back in.
    const trailer = await Promise.all(
      Array.from({ length: 300 }, (_, back) =>
        verify(flipped(issuance.statement.body.sizeBytes - 1 - back)),
      ),
    );
    trailer.forEach((verdict) => {
      assert.deepEqual(failedChecks(verdict), ["file_unmodified"]);
    });
    assert.equal((await verify(flipped(file.length - 3))).valid, false);
    assert.equal((await verify(new Uint8Array([...file, 0x0a]))).valid, false);
    assert.equal(
      (await verify(file.subarray(0, issuance.statement.body.sizeBytes))).valid,
      false,
    );
  });

  test("a photo with no Digital seal fails every paper check", async () => {
    assert.deepEqual(
      failedChecks(await verifyOffline(offlinePorts)(png(1, 1))),
      ["digital_seal_found", "digital_seal_valid", "not_expired"],
    );
  });

  test("the longest purpose and recipient still fit the Digital seal", async () => {
    const { issuance, outboxPath } = await certify({
      purpose: "ก".repeat(200),
      recipient: "ข".repeat(200),
    });
    const verdict = await verifyWithRegistry(ports.verification)(
      scannedQr(new Uint8Array(readFileSync(outboxPath))),
    );
    assert.equal(verdict.valid, true);
    assert.equal(verdict.digitalSeal?.purpose, issuance.statement.purpose);
  });

  test("a scan of the printed copy verifies by its Digital seal, which says what the paper should", async () => {
    const { issuance, outboxPath } = await certify({
      recipient: "ธนาคารกรุงเทพ",
      expiresAt: "2099-01-31T16:59:00.000Z",
    });
    const scan = scannedQr(new Uint8Array(readFileSync(outboxPath)));
    const digitalSeal = {
      issuanceId: issuance.id,
      principalName: NAME,
      kind: "driving_license",
      purpose: "เปิดบัญชีธนาคาร",
      recipient: "ธนาคารกรุงเทพ",
      issuedAt: issuance.statement.issuedAt,
      expiresAt: "2099-01-31T16:59:00.000Z",
    };

    const verdict = await trusted.client.verify(scan);
    assert.ok(verdict.ok);
    assert.deepEqual(verdict.value, {
      valid: true,
      issuanceId: issuance.id,
      vaultKeyId: vault.vaultKeyId,
      digitalSeal,
      checks: [
        { name: "digital_seal_found", passed: true },
        { name: "digital_seal_valid", passed: true },
        { name: "not_expired", passed: true },
        { name: "issued_by_this_vault", passed: true },
        { name: "recorded", passed: true },
        { name: "not_revoked", passed: true },
      ],
    });
  });

  test("anyone can check a scan of the paper with no vault", async () => {
    const { issuance, outboxPath } = await certify({
      recipient: "ธนาคารกรุงเทพ",
    });
    const verdict = await verifyOffline(offlinePorts)(
      scannedQr(new Uint8Array(readFileSync(outboxPath))),
    );
    assert.equal(verdict.valid, true);
    assert.deepEqual(
      [verdict.digitalSeal?.purpose, verdict.vaultKeyId],
      [issuance.statement.purpose, vault.vaultKeyId],
    );
  });

  test("a finalized issuance cannot be finalized again", async () => {
    const { issuance } = await certify();
    const again = await finalize(ports.issuance)(
      { keyId: trusted.keyId, publicKey: trusted.keys.publicKey },
      {
        issuanceId: issuance.id,
        attestation: Attestation.parse("A".repeat(86)),
      },
    );
    assert.deepEqual(again, err({ kind: "not_prepared" }));
  });

  test("an agent downloads a copy again, with its own overlay lines", async () => {
    const { issuance, content } = await certify({
      overlayLines: ["Certified true copy", "For visa application only"],
    });
    assert.deepEqual(issuance.statement.overlayLines, [
      "Certified true copy",
      "For visa application only",
    ]);
    const downloaded = await trusted.client.exportIssuedPdf(issuance.id);
    assert.ok(downloaded.ok);
    assert.deepEqual(downloaded.value.content, content);
  });

  test("a removed handwritten signature goes on no new copy, and the copies that carry it still verify", async () => {
    const added = capture(ports.custody)(OPERATOR, {
      label: "initials",
      drawing: { via: "svg", svg: '<svg><path d="M0 0 L9 9"/></svg>' },
    });
    assert.ok(added.ok);
    const { id } = added.value;
    const { issuance, content } = await certify({ handwrittenSignature: id });
    assert.equal(issuance.statement.handwrittenSignature?.id, id);
    const remove = removeHandwrittenSignature(ports.custody);
    assert.ok(remove(OPERATOR, id).ok);
    assert.deepEqual(
      remove(OPERATOR, id),
      err({ kind: "handwritten_signature_not_found" }),
    );
    assert.deepEqual(
      await trusted.client.certify({
        sourceDocumentId: document.id,
        purpose: "x",
        handwrittenSignature: id,
      }),
      err({
        kind: "handwritten_signature_not_found",
        handwrittenSignatureId: id,
      }),
    );
    const verdict = await trusted.client.verify(content);
    assert.equal(verdict.ok && verdict.value.valid, true);
  });

  test("revocation is permanent, empties the outbox and fails registry verification", async () => {
    const { issuance, outboxPath } = await certify();
    const file = new Uint8Array(readFileSync(outboxPath));

    const revoked = await trusted.client.revoke({
      issuanceId: issuance.id,
      reason: "issued in error",
    });
    assert.ok(revoked.ok);
    assert.equal(revoked.value.status, "revoked");
    assert.equal(existsSync(outboxPath), false);
    assert.deepEqual(
      await trusted.client.revoke({ issuanceId: issuance.id, reason: "again" }),
      err({ kind: "not_finalized" }),
    );

    assert.equal((await verifyOffline(offlinePorts)(file)).valid, true);
    assert.equal(
      (await verifyOffline(offlinePorts)(scannedQr(file))).valid,
      true,
    );
    assert.deepEqual(
      failedChecks(await verifyWithRegistry(ports.verification)(file)),
      ["not_revoked"],
    );
    assert.deepEqual(
      failedChecks(
        await verifyWithRegistry(ports.verification)(scannedQr(file)),
      ),
      ["not_revoked"],
    );

    const listed = await trusted.client.listIssuances();
    assert.ok(listed.ok);
    assert.equal(
      listed.value.find(({ id }) => id === issuance.id)?.status,
      "revoked",
    );
  });

  test("a copy from another vault passes the checks from the file, and fails this vault's", async () => {
    const { outboxPath } = await certify();
    const file = new Uint8Array(readFileSync(outboxPath));
    const otherHome = mkdtempSync(join(tmpdir(), "paper-vault-"));
    assert.ok(createVaultHome(otherHome, "Malee Sukjai").ok);
    const other = openVault(otherHome);
    assert.ok(other.ok);

    const verdict = await verifyWithRegistry(other.value.ports.verification)(
      file,
    );
    const scanned = await verifyWithRegistry(other.value.ports.verification)(
      scannedQr(file),
    );
    other.value.close();
    rmSync(otherHome, { recursive: true, force: true });
    assert.deepEqual(failedChecks(verdict), [
      "issued_by_this_vault",
      "signer_registered",
      "recorded",
      "anchored",
      "not_revoked",
    ]);
    assert.deepEqual(failedChecks(scanned), [
      "issued_by_this_vault",
      "recorded",
      "not_revoked",
    ]);
    assert.deepEqual(
      [verdict.vaultKeyId, scanned.vaultKeyId],
      [vault.vaultKeyId, vault.vaultKeyId],
    );
  });
});

suite("audit", () => {
  test("every state change is an entry, the ledger verifies, and no entry holds contents", () => {
    const ledger = verifyLedger(ports.audit)();
    assert.ok(ledger.ok);
    const entries = recentEntries(ports.audit)(ledger.value.entries);
    assert.equal(entries.length, ledger.value.entries);

    const types = new Set(entries.map((entry) => entry.event.type));
    assert.deepEqual([...types].sort(), [
      "AgentKeyRegistered",
      "HandwrittenSignatureCaptured",
      "HandwrittenSignatureRemoved",
      "IssuanceFinalized",
      "IssuancePrepared",
      "IssuanceRevoked",
      "SourceDocumentDeposited",
    ]);
    const written = JSON.stringify(entries);
    assert.equal(written.includes(NAME), false);
    assert.equal(written.includes("strokes"), false);
    assert.equal(
      entries.some(
        (entry) =>
          entry.event.actor.kind === "agent" &&
          entry.event.actor.keyId === trusted.keyId,
      ),
      true,
    );
  });

  test("a revoked key is refused at once, the copies it signed still verify, and the other keys still work", async () => {
    const { content } = await certify();
    assert.ok(revokeAgentKey(ports.access)(trusted.keyId).ok);
    assert.deepEqual(
      await trusted.client.whoami(),
      err({ kind: "agent_key_revoked" }),
    );
    const verdict = await second.client.verify(content);
    assert.equal(verdict.ok && verdict.value.valid, true);
  });
});
