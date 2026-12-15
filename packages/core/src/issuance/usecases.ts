import type {
  Actor,
  AgentId,
  Attestation,
  CertifyRequest,
  Countersignature,
  CountersignMessage,
  EmbeddedProof,
  FinalizeInput,
  HandwrittenSignatureChoice,
  HandwrittenSignatureId,
  Hash,
  Instant,
  IssuanceId,
  KeyId,
  Need,
  Position,
  PrincipalId,
  Proof,
  PublicKey,
  RevokeInput,
  SourceDocumentId,
  Statement,
  StatementDraft,
  Status,
} from "@paper-vault/validators";

import type { Result, UnitOfWork } from "../result.ts";
import type {
  DraftRejection,
  FinalizeRejection,
  Issuance,
  IssuanceEvent,
  NotFinalized,
} from "./model.ts";
import type { IssuanceStore } from "./repositories.ts";
import { andThenAsync, err, fromNullable, gen, ok, unwrap } from "../result.ts";
import {
  decideFinalize,
  decideRevoke,
  draftOf,
  draftStatement,
  finalized,
  issuanceFinalized,
  issuancePrepared,
  issuanceRevoked,
  prepared,
  statusOf,
} from "./services.ts";

/** The Agent a signed request was authenticated as. */
export type Signer = {
  readonly id: AgentId;
  readonly publicKey: PublicKey;
};

type SourceDocumentRef = {
  readonly principalId: PrincipalId;
  readonly contentHash: Hash;
};

type HandwrittenSignatureRef = {
  readonly id: HandwrittenSignatureId;
  readonly principalId: PrincipalId;
  readonly hash: Hash;
};

type Body = {
  readonly bytes: Uint8Array;
  readonly pageCount: number;
};

export type Outbox = {
  readonly write: (id: IssuanceId, issuedPdf: Uint8Array) => void;
  readonly read: (id: IssuanceId) => Uint8Array | undefined;
  readonly remove: (id: IssuanceId) => void;
  readonly pathOf: (id: IssuanceId) => string;
};

export type IssuancePorts = {
  readonly issuances: IssuanceStore;
  readonly outbox: Outbox;
  readonly sourceDocument: (
    id: SourceDocumentId,
  ) => SourceDocumentRef | undefined;
  readonly handwrittenSignature: (
    id: HandwrittenSignatureId,
  ) => HandwrittenSignatureRef | undefined;
  readonly latestHandwrittenSignature: (
    id: PrincipalId,
  ) => HandwrittenSignatureRef | undefined;
  /** Composes the Body, with the vault's Digital seal in its Footer. */
  readonly composeBody: (
    draft: StatementDraft,
    sourceDocumentId: SourceDocumentId,
  ) => Promise<Body>;
  readonly embed: (body: Uint8Array, embedded: EmbeddedProof) => Uint8Array;
  readonly authorize: (
    actor: Actor,
    principalId: PrincipalId,
    need: Need,
  ) => boolean;
  /** Appends the event to the Ledger and returns where it now stands. */
  readonly record: (event: IssuanceEvent) => Position;
  readonly unitOfWork: UnitOfWork;
  readonly clock: () => Instant;
  readonly mintIssuanceId: () => IssuanceId;
  readonly vaultKey: PublicKey;
  readonly keyIdOf: (key: PublicKey) => KeyId;
  readonly hash: (bytes: Uint8Array) => Hash;
  readonly hashStatement: (statement: Statement) => Hash;
  readonly verifyAttestation: (
    statement: Statement,
    attestation: Attestation,
    signerKey: PublicKey,
  ) => boolean;
  readonly countersign: (message: CountersignMessage) => Countersignature;
  readonly defaultCertification: readonly string[];
  /** The zone whose clocks the default certification writes an expiry in. */
  readonly timeZone: string;
  readonly ceremonyWindowMs: number;
};

type Forbidden = { readonly kind: "forbidden" };

type IssuanceNotFound = { readonly kind: "issuance_not_found" };

export type PrepareRejection =
  | Forbidden
  | DraftRejection
  | {
      readonly kind: "source_document_not_found";
      readonly sourceDocumentId: SourceDocumentId;
    }
  | { readonly kind: "handwritten_signature_not_found" }
  | { readonly kind: "no_handwritten_signature" };

/** An Issuance as the vault reports it at one instant, with where the outbox keeps its PDF while it holds one. */
export type IssuanceView = Issuance & {
  readonly status: Status;
  readonly outboxPath?: string;
};

/** Where an issued PDF is, with its bytes for an Actor that may export. */
export type Delivery = {
  readonly outboxPath: string;
  readonly content: Uint8Array | undefined;
};

const allowed = (holds: boolean): Result<undefined, Forbidden> =>
  holds ? ok(undefined) : err({ kind: "forbidden" });

const actorOf = (agent: Signer): Actor => ({
  kind: "agent",
  agentId: agent.id,
});

/** The outbox holds an issued PDF from finalize until revoke, expired or not. */
const viewOf = (ports: IssuancePorts, issuance: Issuance): IssuanceView => ({
  ...issuance,
  status: statusOf(issuance, ports.clock()),
  ...(issuance.state === "finalized"
    ? { outboxPath: ports.outbox.pathOf(issuance.id) }
    : {}),
});

type SignatureRejection =
  | { readonly kind: "handwritten_signature_not_found" }
  | { readonly kind: "no_handwritten_signature" };

const ownedBy = (
  principalId: PrincipalId,
  signature: HandwrittenSignatureRef | undefined,
): HandwrittenSignatureRef | undefined =>
  signature?.principalId === principalId ? signature : undefined;

const placed = (
  ports: IssuancePorts,
  principalId: PrincipalId,
  choice: Exclude<HandwrittenSignatureChoice, "none">,
): Result<HandwrittenSignatureRef, SignatureRejection> =>
  choice === "latest"
    ? fromNullable(ports.latestHandwrittenSignature(principalId), {
        kind: "no_handwritten_signature",
      })
    : fromNullable(ownedBy(principalId, ports.handwrittenSignature(choice)), {
        kind: "handwritten_signature_not_found",
      });

const chosen = (
  ports: IssuancePorts,
  principalId: PrincipalId,
  choice: HandwrittenSignatureChoice,
): Result<HandwrittenSignatureRef | undefined, SignatureRejection> =>
  choice === "none" ? ok(undefined) : placed(ports, principalId, choice);

const drafted = (
  ports: IssuancePorts,
  agent: Signer,
  request: CertifyRequest,
): Result<StatementDraft, PrepareRejection> =>
  gen(function* () {
    const source = yield* unwrap(
      fromNullable(ports.sourceDocument(request.sourceDocumentId), {
        kind: "source_document_not_found",
        sourceDocumentId: request.sourceDocumentId,
      }),
    );
    yield* unwrap(
      allowed(ports.authorize(actorOf(agent), source.principalId, "certify")),
    );
    const signature = yield* unwrap(
      chosen(ports, source.principalId, request.handwrittenSignature),
    );
    return yield* unwrap(
      draftStatement({
        id: ports.mintIssuanceId(),
        vaultKeyId: ports.keyIdOf(ports.vaultKey),
        signerKeyId: ports.keyIdOf(agent.publicKey),
        principalId: source.principalId,
        sourceDocumentHash: source.contentHash,
        handwrittenSignature: signature && {
          id: signature.id,
          hash: signature.hash,
        },
        request,
        defaultCertification: ports.defaultCertification,
        timeZone: ports.timeZone,
        now: ports.clock(),
      }),
    );
  });

export const prepare =
  (ports: IssuancePorts) =>
  (
    agent: Signer,
    request: CertifyRequest,
  ): Promise<Result<Statement, PrepareRejection>> =>
    andThenAsync(drafted(ports, agent, request), async (draft) => {
      const body = await ports.composeBody(draft, request.sourceDocumentId);
      const statement: Statement = {
        ...draft,
        body: {
          hash: ports.hash(body.bytes),
          sizeBytes: body.bytes.byteLength,
          pageCount: body.pageCount,
        },
      };
      const issuance = prepared(statement, agent.id, request.sourceDocumentId);
      return ports.unitOfWork(() => {
        ports.issuances.save(issuance);
        ports.record(
          issuancePrepared(
            issuance,
            ports.hashStatement(statement),
            actorOf(agent),
          ),
        );
        return ok(statement);
      });
    });

export type Finalization = {
  readonly issuance: IssuanceView;
  readonly delivery: Delivery;
};

/**
 * Composing is asynchronous and the unit of work is not, so the Body is
 * composed first, for an Issuance that looks ready, and every rule is then
 * checked again inside the unit of work, where nothing can change between
 * the check and the save.
 */
export const finalize =
  (ports: IssuancePorts) =>
  async (
    agent: Signer,
    command: FinalizeInput,
  ): Promise<
    Result<Finalization, Forbidden | IssuanceNotFound | FinalizeRejection>
  > => {
    const actor = actorOf(agent);
    const seen = ports.issuances.find(command.issuanceId);
    const ready =
      seen?.state === "prepared" &&
      seen.agentId === agent.id &&
      ports.authorize(actor, seen.statement.principalId, "certify");
    const body = ready
      ? await ports.composeBody(draftOf(seen.statement), seen.sourceDocumentId)
      : undefined;

    return ports.unitOfWork(() =>
      gen(function* () {
        const issuance = yield* unwrap(
          fromNullable(ports.issuances.find(command.issuanceId), {
            kind: "issuance_not_found",
          }),
        );
        const { statement } = issuance;
        yield* unwrap(
          allowed(ports.authorize(actor, statement.principalId, "certify")),
        );
        const accepted = yield* unwrap(
          decideFinalize(issuance, {
            agentId: agent.id,
            bodyHash: body && ports.hash(body.bytes),
            attestationValid: ports.verifyAttestation(
              statement,
              command.attestation,
              agent.publicKey,
            ),
            now: ports.clock(),
            ceremonyWindowMs: ports.ceremonyWindowMs,
          }),
        );
        const composed = yield* unwrap(
          fromNullable(body, { kind: "body_changed" }),
        );

        const statementHash = ports.hashStatement(statement);
        const anchor = ports.record(
          issuanceFinalized(
            accepted,
            statementHash,
            command.attestation,
            actor,
          ),
        );
        const proof: Proof = {
          v: 1,
          signerKey: agent.publicKey,
          attestation: command.attestation,
          vaultKey: ports.vaultKey,
          anchor,
          countersignature: ports.countersign({
            statementHash,
            attestation: command.attestation,
            signerKey: agent.publicKey,
            anchor,
          }),
        };
        const issued = finalized(accepted, proof);
        const issuedPdf = ports.embed(composed.bytes, { statement, proof });
        ports.issuances.save(issued);
        ports.outbox.write(issued.id, issuedPdf);
        return {
          issuance: viewOf(ports, issued),
          delivery: {
            outboxPath: ports.outbox.pathOf(issued.id),
            content: ports.authorize(actor, statement.principalId, "export")
              ? issuedPdf
              : undefined,
          },
        };
      }),
    );
  };

export const revoke =
  (ports: IssuancePorts) =>
  (
    actor: Actor,
    command: RevokeInput,
  ): Result<IssuanceView, Forbidden | IssuanceNotFound | NotFinalized> =>
    ports.unitOfWork(() =>
      gen(function* () {
        const issuance = yield* unwrap(
          fromNullable(ports.issuances.find(command.issuanceId), {
            kind: "issuance_not_found",
          }),
        );
        yield* unwrap(
          allowed(
            ports.authorize(actor, issuance.statement.principalId, "certify"),
          ),
        );
        const revoked = yield* unwrap(
          decideRevoke(
            issuance,
            { actor, reason: command.reason },
            ports.clock(),
          ),
        );
        ports.issuances.save(revoked);
        ports.record(issuanceRevoked(revoked));
        ports.outbox.remove(revoked.id);
        return viewOf(ports, revoked);
      }),
    );

export const listIssuances =
  (ports: IssuancePorts) =>
  (
    actor: Actor,
    principalId: PrincipalId,
  ): Result<readonly IssuanceView[], Forbidden> =>
    ports.authorize(actor, principalId, "any")
      ? ok(
          ports.issuances
            .ofPrincipal(principalId)
            .map((issuance) => viewOf(ports, issuance)),
        )
      : err({ kind: "forbidden" });

export const readIssuance =
  (ports: IssuancePorts) =>
  (
    actor: Actor,
    id: IssuanceId,
  ): Result<IssuanceView, Forbidden | IssuanceNotFound> =>
    gen(function* () {
      const issuance = yield* unwrap(
        fromNullable(ports.issuances.find(id), { kind: "issuance_not_found" }),
      );
      yield* unwrap(
        allowed(ports.authorize(actor, issuance.statement.principalId, "any")),
      );
      return viewOf(ports, issuance);
    });

export const exportIssuedPdf =
  (ports: IssuancePorts) =>
  (
    actor: Actor,
    id: IssuanceId,
  ): Result<Delivery, Forbidden | IssuanceNotFound | NotFinalized> =>
    gen(function* () {
      const issuance = yield* unwrap(
        fromNullable(ports.issuances.find(id), { kind: "issuance_not_found" }),
      );
      const { principalId } = issuance.statement;
      yield* unwrap(allowed(ports.authorize(actor, principalId, "any")));
      const issuedPdf = yield* unwrap(
        fromNullable(
          issuance.state === "finalized" ? ports.outbox.read(id) : undefined,
          { kind: "not_finalized" },
        ),
      );
      return {
        outboxPath: ports.outbox.pathOf(id),
        content: ports.authorize(actor, principalId, "export")
          ? issuedPdf
          : undefined,
      };
    });
