import type {
  Actor,
  AgentId,
  Attestation,
  CertifyRequest,
  DigitalSealMessage,
  HandwrittenSignatureId,
  Hash,
  Instant,
  IssuanceId,
  KeyId,
  PrincipalId,
  Proof,
  SourceDocumentId,
  SourceDocumentKind,
  Statement,
  StatementDraft,
  Status,
} from "@paper-vault/validators";
import {
  MAX_OVERLAY_LINE_LENGTH,
  MAX_OVERLAY_LINES,
} from "@paper-vault/validators";

import type { Result } from "../result.ts";
import type {
  DraftRejection,
  Finalized,
  FinalizeRejection,
  Issuance,
  IssuanceEvent,
  NotFinalized,
  Prepared,
  Revoked,
} from "./model.ts";
import { andThen, err, firstBroken, map, ok } from "../result.ts";

/** The minute `instant` reads on the clocks of `timeZone`, as YYYY-MM-DD HH:mm. */
const wallClock = (instant: Instant, timeZone: string): string => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    calendar: "gregory",
    numberingSystem: "latn",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(new Date(instant));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((found) => found.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
};

/**
 * The slots of a default certification and what fills each. A line with a
 * slot that the request leaves empty is left out, so a copy never prints a
 * recipient or an expiry it was not given.
 */
const slotsOf = (
  request: CertifyRequest,
  timeZone: string,
): readonly (readonly [string, string | undefined])[] => [
  ["{purpose}", request.purpose],
  ["{recipient}", request.recipient],
  [
    "{expiresAt}",
    request.expiresAt === undefined
      ? undefined
      : wallClock(request.expiresAt, timeZone),
  ],
];

const filledIn = (
  line: string,
  slots: ReturnType<typeof slotsOf>,
): readonly string[] =>
  slots.some(([slot, value]) => value === undefined && line.includes(slot))
    ? []
    : [
        slots.reduce(
          (text, [slot, value = ""]) => text.replaceAll(slot, () => value),
          line,
        ),
      ];

const expiryRules = (
  expiresAt: Instant | undefined,
  now: Instant,
): readonly (readonly [boolean, DraftRejection])[] =>
  expiresAt === undefined
    ? []
    : [[expiresAt <= now, { kind: "expiry_not_in_future", expiresAt, now }]];

export const draftStatement = (facts: {
  readonly id: IssuanceId;
  readonly vaultKeyId: KeyId;
  readonly signerKeyId: KeyId;
  readonly principalId: PrincipalId;
  readonly sourceDocumentHash: Hash;
  readonly handwrittenSignature:
    { readonly id: HandwrittenSignatureId; readonly hash: Hash } | undefined;
  readonly request: CertifyRequest;
  readonly defaultCertification: readonly string[];
  readonly timeZone: string;
  readonly now: Instant;
}): Result<StatementDraft, DraftRejection> => {
  const { request } = facts;
  const slots = slotsOf(request, facts.timeZone);
  const overlayLines =
    request.overlayLines ??
    facts.defaultCertification.flatMap((line) => filledIn(line, slots));
  return map(
    firstBroken<DraftRejection>([
      [
        overlayLines.length > MAX_OVERLAY_LINES,
        { kind: "too_many_overlay_lines" },
      ],
      [
        overlayLines.some((line) => line.length > MAX_OVERLAY_LINE_LENGTH),
        { kind: "overlay_line_too_long" },
      ],
      ...expiryRules(request.expiresAt, facts.now),
    ]),
    () => ({
      v: 1,
      issuanceId: facts.id,
      vaultKeyId: facts.vaultKeyId,
      signerKeyId: facts.signerKeyId,
      principalId: facts.principalId,
      sourceDocumentHash: facts.sourceDocumentHash,
      overlayLines,
      handwrittenSignature: facts.handwrittenSignature,
      purpose: request.purpose,
      recipient: request.recipient,
      issuedAt: facts.now,
      expiresAt: request.expiresAt,
    }),
  );
};

export const draftOf = (statement: Statement): StatementDraft => {
  const { body: _body, ...draft } = statement;
  return draft;
};

export const prepared = (
  statement: Statement,
  agentId: AgentId,
  sourceDocumentId: SourceDocumentId,
): Prepared => ({
  state: "prepared",
  id: statement.issuanceId,
  agentId,
  sourceDocumentId,
  statement,
});

const elapsedMs = (from: Instant, to: Instant): number =>
  Date.parse(to) - Date.parse(from);

export const decideFinalize = (
  issuance: Issuance,
  facts: {
    readonly agentId: AgentId;
    readonly bodyHash: Hash | undefined;
    readonly attestationValid: boolean;
    readonly now: Instant;
    readonly ceremonyWindowMs: number;
  },
): Result<Prepared, FinalizeRejection> =>
  andThen(
    issuance.state === "prepared"
      ? ok(issuance)
      : err({ kind: "not_prepared" }),
    (held) =>
      map(
        firstBroken<FinalizeRejection>([
          [held.agentId !== facts.agentId, { kind: "not_the_preparing_agent" }],
          [
            elapsedMs(held.statement.issuedAt, facts.now) >
              facts.ceremonyWindowMs,
            { kind: "ceremony_window_passed" },
          ],
          [
            facts.bodyHash !== held.statement.body.hash,
            { kind: "body_changed" },
          ],
          [!facts.attestationValid, { kind: "attestation_invalid" }],
        ]),
        () => held,
      ),
  );

export const finalized = (issuance: Prepared, proof: Proof): Finalized => ({
  ...issuance,
  state: "finalized",
  proof,
});

export const decideRevoke = (
  issuance: Issuance,
  command: { readonly actor: Actor; readonly reason: string },
  now: Instant,
): Result<Revoked, NotFinalized> =>
  issuance.state === "finalized"
    ? ok({
        ...issuance,
        state: "revoked",
        revokedAt: now,
        revokedBy: command.actor,
        reason: command.reason,
      })
    : err({ kind: "not_finalized" });

const isPast = (expiresAt: Instant | undefined, now: Instant): boolean =>
  expiresAt !== undefined && expiresAt <= now;

export const statusOf = (issuance: Issuance, now: Instant): Status =>
  issuance.state === "finalized" && isPast(issuance.statement.expiresAt, now)
    ? "expired"
    : issuance.state;

export const issuancePrepared = (
  issuance: Prepared,
  statementHash: Hash,
  actor: Actor,
): IssuanceEvent => ({
  type: "IssuancePrepared",
  actor,
  details: {
    issuanceId: issuance.id,
    principalId: issuance.statement.principalId,
    agentId: issuance.agentId,
    statementHash,
  },
});

export const issuanceFinalized = (
  issuance: Prepared,
  statementHash: Hash,
  attestation: Attestation,
  actor: Actor,
): IssuanceEvent => ({
  type: "IssuanceFinalized",
  actor,
  details: { issuanceId: issuance.id, statementHash, attestation },
});

export const issuanceRevoked = (issuance: Revoked): IssuanceEvent => ({
  type: "IssuanceRevoked",
  actor: issuance.revokedBy,
  details: { issuanceId: issuance.id, reason: issuance.reason },
});

/** What the Digital seal of a copy vouches for: what the paper says, taken from its Statement and its SourceDocument. */
export const digitalSealMessageOf = (
  statement: StatementDraft,
  principalName: string,
  kind: SourceDocumentKind,
): DigitalSealMessage => ({
  issuanceId: statement.issuanceId,
  principalName,
  kind,
  purpose: statement.purpose,
  ...(statement.recipient === undefined
    ? {}
    : { recipient: statement.recipient }),
  issuedAt: statement.issuedAt,
  ...(statement.expiresAt === undefined
    ? {}
    : { expiresAt: statement.expiresAt }),
});
