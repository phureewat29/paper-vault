import { invariant, zip } from "es-toolkit";

import type {
  Actor,
  Format,
  HandwrittenSignatureId,
  Hash,
  Instant,
  Side,
  SourceDocumentId,
  SourceDocumentKind,
} from "@paper-vault/validators";
import { Ink } from "@paper-vault/validators";

import type { Result, UnitOfWork } from "../result.ts";
import type {
  CaptureRejection,
  DepositedFormat,
  DepositRejection,
  Drawing,
  Filed,
  HandwrittenSignature,
  HandwrittenSignatureCaptured,
  HandwrittenSignatureRemoved,
  Inspection,
  Kept,
  Portrait,
  RealSide,
  SheetRectification,
  SideRectification,
  SourceDocument,
  SourceDocumentDeposited,
} from "./model.ts";
import type {
  HandwrittenSignatureStore,
  SourceDocumentStore,
} from "./repositories.ts";
import { all, andThenAsync, fromNullable, gen, ok, unwrap } from "../result.ts";
import {
  checkDeposit,
  formatOf,
  handwrittenSignatureCaptured,
  handwrittenSignatureRemoved,
  hashedTogether,
  inkOf,
  isTooLarge,
  placementOf,
  sheetKept,
  sideKept,
  sourceDocumentDeposited,
} from "./services.ts";

type CustodyEvent =
  | SourceDocumentDeposited
  | HandwrittenSignatureCaptured
  | HandwrittenSignatureRemoved;

/** What a ciphertext is tied to, so that it opens only in its own place. */
type Binding = {
  readonly id: string;
  readonly kind: string;
};

export type CustodyPorts = {
  readonly sourceDocuments: SourceDocumentStore;
  readonly handwrittenSignatures: HandwrittenSignatureStore;
  readonly seal: (binding: Binding, plaintext: Uint8Array) => Uint8Array;
  readonly open: (
    binding: Binding,
    sealed: Uint8Array,
  ) => Uint8Array | undefined;
  readonly hash: (bytes: Uint8Array) => Hash;
  readonly inspect: (
    format: Format,
    content: Uint8Array,
  ) => Promise<Inspection>;
  readonly rectifySide: (
    picture: Uint8Array,
    real: RealSide,
  ) => Promise<SideRectification>;
  readonly rectifySheet: (picture: Uint8Array) => Promise<SheetRectification>;
  readonly record: (event: CustodyEvent) => unknown;
  readonly unitOfWork: UnitOfWork;
  readonly clock: () => Instant;
  readonly mintSourceDocumentId: () => SourceDocumentId;
  readonly mintHandwrittenSignatureId: () => HandwrittenSignatureId;
};

const inkBinding = ({ id }: HandwrittenSignature): Binding => ({
  id,
  kind: "handwritten_signature",
});

const fileBinding = (document: SourceDocument, side: Side): Binding => ({
  id: document.id,
  kind: `${document.kind}/${side}`,
});

type DepositCommand = {
  readonly kind: SourceDocumentKind;
  readonly label: string;
  /** One file per Side, in the kind's order, or one scan. */
  readonly contents: readonly Uint8Array[];
};

const UNREAD: Inspection = { condition: "unreadable" };

const inspectionOf = async (
  ports: CustodyPorts,
  format: DepositedFormat | undefined,
  content: Uint8Array,
): Promise<Inspection> => {
  switch (format) {
    case undefined:
      return UNREAD;
    // Rectification reads it, and refuses one it cannot decode.
    case "heic":
      return { condition: "readable" };
    case "png":
    case "jpeg":
    case "pdf":
      return ports.inspect(format, content);
  }
};

/** One file as it is kept: a PDF as it came, and of a picture the page it shows. */
const kept = async (
  ports: CustodyPorts,
  { real, ...filed }: Filed,
  content: Uint8Array,
  file: number,
): Promise<Result<Kept, DepositRejection>> => {
  if (filed.format === "pdf")
    return ok({
      side: filed.side,
      format: "pdf",
      content,
      rectifiedFrom: undefined,
    });
  const picture = { content, hash: ports.hash(content) };
  return real === undefined
    ? sheetKept(filed, file, picture, await ports.rectifySheet(content))
    : sideKept(
        { ...filed, real },
        file,
        picture,
        await ports.rectifySide(content, real),
      );
};

export const deposit =
  (ports: CustodyPorts) =>
  async (
    actor: Actor,
    command: DepositCommand,
  ): Promise<Result<SourceDocument, DepositRejection>> => {
    const tooLarge = isTooLarge(command.contents);
    const inspected = await Promise.all(
      command.contents.map(async (content) => {
        const format = formatOf(content);
        return {
          format,
          inspection: tooLarge
            ? UNREAD
            : await inspectionOf(ports, format, content),
        };
      }),
    );
    const checked = () =>
      checkDeposit({
        tooLarge,
        kind: command.kind,
        files: inspected,
      });
    // Rectifying takes a second or more, so it waits on the checks and runs outside the unit of work, which checks again.
    const files = await andThenAsync(checked(), (filed) =>
      Promise.all(
        zip(filed, command.contents).map(([file, content], index) =>
          kept(ports, file, content, index),
        ),
      ).then(all),
    );

    return ports.unitOfWork(() =>
      gen(function* () {
        yield* unwrap(checked());
        const keeping = yield* unwrap(files);
        const sourceFiles = keeping.map(
          ({ side, format, content, rectifiedFrom }) => ({
            side,
            format,
            contentHash: ports.hash(content),
            sizeBytes: content.byteLength,
            ...(rectifiedFrom === undefined ? {} : { rectifiedFrom }),
          }),
        );
        const document: SourceDocument = {
          id: ports.mintSourceDocumentId(),
          kind: command.kind,
          label: command.label,
          files: sourceFiles,
          contentHash: ports.hash(
            hashedTogether(sourceFiles.map((file) => file.contentHash)),
          ),
          depositedAt: ports.clock(),
        };
        ports.sourceDocuments.add(
          document,
          keeping.map((file) =>
            ports.seal(fileBinding(document, file.side), file.content),
          ),
        );
        ports.record(sourceDocumentDeposited(document, actor));
        return document;
      }),
    );
  };

export const listSourceDocuments =
  (ports: CustodyPorts) => (): readonly SourceDocument[] =>
    ports.sourceDocuments.all();

type CaptureCommand = {
  readonly label: string;
  readonly drawing: Drawing;
};

export const capture =
  (ports: CustodyPorts) =>
  (
    actor: Actor,
    command: CaptureCommand,
  ): Result<HandwrittenSignature, CaptureRejection> =>
    ports.unitOfWork(() =>
      gen(function* () {
        const ink = yield* unwrap(inkOf(command.drawing));
        const plaintext = new TextEncoder().encode(JSON.stringify(ink));
        const signature: HandwrittenSignature = {
          id: ports.mintHandwrittenSignatureId(),
          label: command.label,
          hash: ports.hash(plaintext),
          capturedAt: ports.clock(),
        };
        ports.handwrittenSignatures.add(
          signature,
          ports.seal(inkBinding(signature), plaintext),
        );
        ports.record(
          handwrittenSignatureCaptured(signature, command.drawing.via, actor),
        );
        return signature;
      }),
    );

/** Latest first. */
export const listHandwrittenSignatures =
  (ports: CustodyPorts) => (): readonly HandwrittenSignature[] =>
    ports.handwrittenSignatures.all();

/** Deletes the ink. The copies that carry it stay as they were issued. */
export const removeHandwrittenSignature =
  (ports: CustodyPorts) =>
  (
    actor: Actor,
    id: HandwrittenSignatureId,
  ): Result<
    HandwrittenSignature,
    { readonly kind: "handwritten_signature_not_found" }
  > =>
    ports.unitOfWork(() =>
      gen(function* () {
        const signature = yield* unwrap(
          fromNullable(ports.handwrittenSignatures.find(id), {
            kind: "handwritten_signature_not_found",
          }),
        );
        ports.handwrittenSignatures.remove(id);
        ports.record(handwrittenSignatureRemoved(id, actor));
        return signature;
      }),
    );

/** Opens a ciphertext and checks it against the hash taken when it came in. */
const opened = (
  ports: CustodyPorts,
  binding: Binding,
  sealed: Uint8Array | undefined,
  hash: Hash,
): Uint8Array => {
  const plaintext = sealed && ports.open(binding, sealed);
  invariant(
    plaintext !== undefined && ports.hash(plaintext) === hash,
    `${binding.id} does not open to what was put in`,
  );
  return plaintext;
};

type ReleasedFile = {
  readonly format: Format;
  readonly content: Uint8Array;
  readonly realWidthMm: number | undefined;
  readonly portrait: Portrait | undefined;
};

type ReleasedSourceDocument = {
  readonly document: SourceDocument;
  readonly files: readonly ReleasedFile[];
};

const releasedFiles = (
  ports: CustodyPorts,
  document: SourceDocument,
): readonly ReleasedFile[] => {
  const sealed = ports.sourceDocuments.sealed(document.id);
  return document.files.map((file, index) => ({
    format: file.format,
    content: opened(
      ports,
      fileBinding(document, file.side),
      sealed[index],
      file.contentHash,
    ),
    ...placementOf(document.kind, file.side),
  }));
};

/**
 * The one way plaintext leaves Custody. Only the wiring of Rendering calls
 * these two: no router, tool or command does.
 */
export const releaseSourceDocument =
  (ports: CustodyPorts) =>
  (id: SourceDocumentId): ReleasedSourceDocument | undefined => {
    const document = ports.sourceDocuments.find(id);
    return document && { document, files: releasedFiles(ports, document) };
  };

export const releaseInk =
  (ports: CustodyPorts) =>
  (id: HandwrittenSignatureId): Ink | undefined => {
    const signature = ports.handwrittenSignatures.find(id);
    return (
      signature &&
      Ink.parse(
        JSON.parse(
          new TextDecoder().decode(
            opened(
              ports,
              inkBinding(signature),
              ports.handwrittenSignatures.sealed(id),
              signature.hash,
            ),
          ),
        ),
      )
    );
  };
