import { invariant, zip } from "es-toolkit";

import type {
  Actor,
  Format,
  HandwrittenSignatureId,
  Hash,
  Instant,
  Need,
  PrincipalId,
  PrincipalKind,
  Side,
  SourceDocumentId,
  SourceDocumentKind,
} from "@paper-vault/validators";
import { Ink } from "@paper-vault/validators";

import type { Result, UnitOfWork } from "../result.ts";
import type {
  CaptureRejection,
  DepositRejection,
  Drawing,
  Filed,
  HandwrittenSignature,
  HandwrittenSignatureCaptured,
  Inspection,
  Kept,
  Portrait,
  Principal,
  PrincipalCreated,
  Rectification,
  SourceDocument,
  SourceDocumentDeposited,
} from "./model.ts";
import type {
  HandwrittenSignatureStore,
  PrincipalStore,
  SourceDocumentStore,
} from "./repositories.ts";
import {
  all,
  andThenAsync,
  err,
  fromNullable,
  gen,
  ok,
  unwrap,
} from "../result.ts";
import {
  checkDeposit,
  formatOf,
  handwrittenSignatureCaptured,
  hashedTogether,
  inkOf,
  isCopied,
  isTooLarge,
  keptFrom,
  placementOf,
  principalCreated,
  sourceDocumentDeposited,
} from "./services.ts";

type CustodyEvent =
  PrincipalCreated | SourceDocumentDeposited | HandwrittenSignatureCaptured;

/** What a ciphertext is tied to, so that it opens only in its own place. */
export type Binding = {
  readonly id: string;
  readonly principalId: PrincipalId;
  readonly kind: string;
};

export type CustodyPorts = {
  readonly principals: PrincipalStore;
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
  readonly rectify: (
    photo: Uint8Array,
    real: { readonly widthMm: number; readonly heightMm: number },
  ) => Promise<Rectification>;
  readonly authorize: (
    actor: Actor,
    principalId: PrincipalId,
    need: Need,
  ) => boolean;
  readonly record: (event: CustodyEvent) => unknown;
  readonly unitOfWork: UnitOfWork;
  readonly clock: () => Instant;
  readonly mintPrincipalId: () => PrincipalId;
  readonly mintSourceDocumentId: () => SourceDocumentId;
  readonly mintHandwrittenSignatureId: () => HandwrittenSignatureId;
};

type Forbidden = { readonly kind: "forbidden" };

const HANDWRITTEN_SIGNATURE = "handwritten_signature";

const bindingOf = (
  held: { readonly id: string; readonly principalId: PrincipalId },
  kind: string,
): Binding => ({ id: held.id, principalId: held.principalId, kind });

const fileBinding = (document: SourceDocument, side: Side): Binding =>
  bindingOf(document, `${document.kind}/${side}`);

export const createPrincipal =
  (ports: CustodyPorts) =>
  (
    actor: Actor,
    command: { readonly kind: PrincipalKind; readonly name: string },
  ): Principal => {
    const principal: Principal = {
      id: ports.mintPrincipalId(),
      kind: command.kind,
      name: command.name,
      createdAt: ports.clock(),
    };
    ports.unitOfWork(() => {
      ports.principals.add(principal);
      ports.record(principalCreated(principal, actor));
      return ok(principal);
    });
    return principal;
  };

export const listPrincipals =
  (ports: CustodyPorts) => (): readonly Principal[] =>
    ports.principals.all();

export type DepositCommand = {
  readonly principalId: PrincipalId;
  readonly kind: SourceDocumentKind;
  readonly label: string;
  /** One file per Side, in the kind's order, or one scan. */
  readonly contents: readonly Uint8Array[];
};

const UNREAD: Inspection = { condition: "unreadable" };

/** Each file as it is kept: as it came, or the Side rectified out of the photo. */
const kept = async (
  ports: CustodyPorts,
  filed: readonly Filed[],
  contents: readonly Uint8Array[],
): Promise<Result<readonly Kept[], DepositRejection>> =>
  all(
    await Promise.all(
      zip(filed, contents).map(async ([file, content], index) =>
        file.rectifyTo === undefined
          ? ok({ ...file, content, rectifiedFrom: undefined })
          : keptFrom(
              file.rectifyTo,
              index,
              await ports.rectify(content, file.rectifyTo),
              ports.hash(content),
            ),
      ),
    ),
  );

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
        const unread = format === undefined || tooLarge;
        return {
          format,
          inspection: unread ? UNREAD : await ports.inspect(format, content),
        };
      }),
    );
    const checked = () =>
      checkDeposit({
        allowed: ports.authorize(actor, command.principalId, "deposit"),
        principalExists:
          ports.principals.find(command.principalId) !== undefined,
        tooLarge,
        kind: command.kind,
        files: inspected,
      });
    // Rectifying takes a second or two, so it waits on the checks and runs outside the unit of work, which checks again.
    const files = await andThenAsync(checked(), (filed) =>
      kept(ports, filed, command.contents),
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
          principalId: command.principalId,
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
  (ports: CustodyPorts) =>
  (
    actor: Actor,
    principalId: PrincipalId,
  ): Result<readonly SourceDocument[], Forbidden> =>
    ports.authorize(actor, principalId, "any")
      ? ok(ports.sourceDocuments.ofPrincipal(principalId))
      : err({ kind: "forbidden" });

export type CaptureCommand = {
  readonly principalId: PrincipalId;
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
        yield* unwrap(
          fromNullable(ports.principals.find(command.principalId), {
            kind: "principal_not_found",
          }),
        );
        const ink = yield* unwrap(inkOf(command.drawing));
        const plaintext = new TextEncoder().encode(JSON.stringify(ink));
        const signature: HandwrittenSignature = {
          id: ports.mintHandwrittenSignatureId(),
          principalId: command.principalId,
          label: command.label,
          hash: ports.hash(plaintext),
          capturedAt: ports.clock(),
        };
        ports.handwrittenSignatures.add(
          signature,
          ports.seal(bindingOf(signature, HANDWRITTEN_SIGNATURE), plaintext),
        );
        ports.record(
          handwrittenSignatureCaptured(signature, command.drawing.via, actor),
        );
        return signature;
      }),
    );

export const listHandwrittenSignatures =
  (ports: CustodyPorts) =>
  (
    actor: Actor,
    principalId: PrincipalId,
  ): Result<readonly HandwrittenSignature[], Forbidden> =>
    ports.authorize(actor, principalId, "any")
      ? ok(ports.handwrittenSignatures.ofPrincipal(principalId))
      : err({ kind: "forbidden" });

/** Opens a ciphertext and checks it against the hash taken when it came in. */
const opened = (
  ports: CustodyPorts,
  binding: Binding,
  sealed: Uint8Array | undefined,
  hash: string,
): Uint8Array => {
  const plaintext = sealed && ports.open(binding, sealed);
  invariant(
    plaintext !== undefined && ports.hash(plaintext) === hash,
    `${binding.id} does not open to what was put in`,
  );
  return plaintext;
};

export type ReleasedFile = {
  readonly format: Format;
  readonly content: Uint8Array;
  readonly realWidthMm: number | undefined;
  readonly portrait: Portrait | undefined;
};

export type ReleasedSourceDocument = {
  readonly document: SourceDocument;
  readonly principal: Principal;
  readonly files: readonly ReleasedFile[];
};

const releasedFiles = (
  ports: CustodyPorts,
  document: SourceDocument,
): readonly ReleasedFile[] => {
  const sealed = ports.sourceDocuments.sealed(document.id);
  return document.files.flatMap((file, index) =>
    isCopied(document.kind, file.side)
      ? [
          {
            format: file.format,
            content: opened(
              ports,
              fileBinding(document, file.side),
              sealed[index],
              file.contentHash,
            ),
            ...placementOf(document.kind, file.side),
          },
        ]
      : [],
  );
};

/**
 * The one way plaintext leaves Custody. Only the wiring of Rendering calls
 * these two: no router, tool or command does.
 */
export const releaseSourceDocument =
  (ports: CustodyPorts) =>
  (id: SourceDocumentId): ReleasedSourceDocument | undefined => {
    const document = ports.sourceDocuments.find(id);
    const principal = document && ports.principals.find(document.principalId);
    return (
      document &&
      principal && {
        document,
        principal,
        files: releasedFiles(ports, document),
      }
    );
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
              bindingOf(signature, HANDWRITTEN_SIGNATURE),
              ports.handwrittenSignatures.sealed(id),
              signature.hash,
            ),
          ),
        ),
      )
    );
  };
