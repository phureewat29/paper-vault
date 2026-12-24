import type {
  Actor,
  Attestation,
  CertifyRequest,
  Countersignature,
  CountersignMessage,
  EmbeddedProof,
  FinalizeInput,
  HandwrittenSignatureId,
  Hash,
  Instant,
  IssuanceId,
  KeyId,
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
import {
  andThen,
  andThenAsync,
  fromNullable,
  gen,
  map,
  ok,
  unwrap,
} from "../result.ts";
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
type AuthenticatedAgent = {
  readonly keyId: KeyId;
  readonly publicKey: PublicKey;
};

type HandwrittenSignatureRef = {
  readonly id: HandwrittenSignatureId;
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
  ) => { readonly contentHash: Hash } | undefined;
  readonly handwrittenSignature: (
    id: HandwrittenSignatureId,
  ) => HandwrittenSignatureRef | undefined;
  /** Composes the Body, with the vault's Digital seal in its Footer. */
  readonly composeBody: (
    draft: StatementDraft,
    sourceDocumentId: SourceDocumentId,
  ) => Promise<Body>;
  readonly embed: (body: Uint8Array, embedded: EmbeddedProof) => Uint8Array;
  /** Appends the event to the Ledger and returns where it now stands. */
  readonly record: (event: IssuanceEvent) => Position;
  readonly unitOfWork: UnitOfWork;
  readonly clock: () => Instant;
  readonly mintIssuanceId: () => IssuanceId;
  readonly vaultKey: PublicKey;
  /** Whose vault this is, as each Statement names them. */
  readonly principalId: PrincipalId;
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

type IssuanceNotFound = { readonly kind: "issuance_not_found" };

type PrepareRejection =
  | DraftRejection
  | {
      readonly kind: "source_document_not_found";
      readonly sourceDocumentId: SourceDocumentId;
    }
  | {
      readonly kind: "handwritten_signature_not_found";
      readonly handwrittenSignatureId: HandwrittenSignatureId;
    };

/** An Issuance as the vault reports it at one instant, with where the outbox keeps its PDF while it holds one. */
type IssuanceView = Issuance & {
  readonly status: Status;
  readonly outboxPath?: string;
};

/** An issued PDF, and where the outbox keeps it. */
export type Delivery = {
  readonly outboxPath: string;
  readonly content: Uint8Array;
};

const actorOf = (agent: AuthenticatedAgent): Actor => ({
  kind: "agent",
  keyId: agent.keyId,
});

/** The outbox holds an issued PDF from finalize until revoke, expired or not. */
const viewOf = (ports: IssuancePorts, issuance: Issuance): IssuanceView => ({
  ...issuance,
  status: statusOf(issuance, ports.clock()),
  ...(issuance.state === "finalized"
    ? { outboxPath: ports.outbox.pathOf(issuance.id) }
    : {}),
});

/** The HandwrittenSignature the request chose, or undefined when it chose none. */
const chosen = (
  ports: IssuancePorts,
  { handwrittenSignature: choice }: CertifyRequest,
): Result<HandwrittenSignatureRef | undefined, PrepareRejection> =>
  choice === "none"
    ? ok(undefined)
    : fromNullable(ports.handwrittenSignature(choice), {
        kind: "handwritten_signature_not_found",
        handwrittenSignatureId: choice,
      });

const drafted = (
  ports: IssuancePorts,
  agent: AuthenticatedAgent,
  request: CertifyRequest,
): Result<StatementDraft, PrepareRejection> =>
  gen(function* () {
    const source = yield* unwrap(
      fromNullable(ports.sourceDocument(request.sourceDocumentId), {
        kind: "source_document_not_found",
        sourceDocumentId: request.sourceDocumentId,
      }),
    );
    const signature = yield* unwrap(chosen(ports, request));
    return yield* unwrap(
      draftStatement({
        id: ports.mintIssuanceId(),
        vaultKeyId: ports.keyIdOf(ports.vaultKey),
        signerKeyId: agent.keyId,
        principalId: ports.principalId,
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
    agent: AuthenticatedAgent,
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
      const issuance = prepared(statement, request.sourceDocumentId);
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

type Finalization = {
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
    agent: AuthenticatedAgent,
    command: FinalizeInput,
  ): Promise<Result<Finalization, IssuanceNotFound | FinalizeRejection>> => {
    const actor = actorOf(agent);
    const seen = ports.issuances.find(command.issuanceId);
    const ready =
      seen?.state === "prepared" && seen.statement.signerKeyId === agent.keyId;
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
        const accepted = yield* unwrap(
          decideFinalize(issuance, {
            signerKeyId: agent.keyId,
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
            content: issuedPdf,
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
  ): Result<IssuanceView, IssuanceNotFound | NotFinalized> =>
    ports.unitOfWork(() =>
      gen(function* () {
        const issuance = yield* unwrap(
          fromNullable(ports.issuances.find(command.issuanceId), {
            kind: "issuance_not_found",
          }),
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
  (ports: IssuancePorts) => (): readonly IssuanceView[] =>
    ports.issuances.all().map((issuance) => viewOf(ports, issuance));

export const readIssuance =
  (ports: IssuancePorts) =>
  (id: IssuanceId): Result<IssuanceView, IssuanceNotFound> =>
    map(
      fromNullable(ports.issuances.find(id), { kind: "issuance_not_found" }),
      (issuance) => viewOf(ports, issuance),
    );

export const exportIssuedPdf =
  (ports: IssuancePorts) =>
  (id: IssuanceId): Result<Delivery, IssuanceNotFound | NotFinalized> =>
    andThen(
      fromNullable(ports.issuances.find(id), { kind: "issuance_not_found" }),
      ({ state }) =>
        map(
          fromNullable(
            state === "finalized" ? ports.outbox.read(id) : undefined,
            { kind: "not_finalized" },
          ),
          (content) => ({ outboxPath: ports.outbox.pathOf(id), content }),
        ),
    );
