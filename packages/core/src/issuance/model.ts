import type {
  Actor,
  AgentId,
  Attestation,
  Hash,
  Instant,
  IssuanceId,
  PrincipalId,
  Proof,
  SourceDocumentId,
  Statement,
} from "@paper-vault/validators";

type Held = {
  readonly id: IssuanceId;
  readonly agentId: AgentId;
  readonly sourceDocumentId: SourceDocumentId;
  readonly statement: Statement;
};

export type Prepared = Held & { readonly state: "prepared" };

export type Finalized = Held & {
  readonly state: "finalized";
  readonly proof: Proof;
};

export type Revoked = Held & {
  readonly state: "revoked";
  readonly proof: Proof;
  readonly revokedAt: Instant;
  readonly revokedBy: Actor;
  readonly reason: string;
};

export type Issuance = Prepared | Finalized | Revoked;

export type IssuanceEvent =
  | {
      readonly type: "IssuancePrepared";
      readonly actor: Actor;
      readonly details: {
        readonly issuanceId: IssuanceId;
        readonly principalId: PrincipalId;
        readonly agentId: AgentId;
        readonly statementHash: Hash;
      };
    }
  | {
      readonly type: "IssuanceFinalized";
      readonly actor: Actor;
      readonly details: {
        readonly issuanceId: IssuanceId;
        readonly statementHash: Hash;
        readonly attestation: Attestation;
      };
    }
  | {
      readonly type: "IssuanceRevoked";
      readonly actor: Actor;
      readonly details: {
        readonly issuanceId: IssuanceId;
        readonly reason: string;
      };
    };

export type DraftRejection =
  | { readonly kind: "too_many_overlay_lines" }
  | { readonly kind: "overlay_line_too_long" }
  | {
      readonly kind: "expiry_not_in_future";
      /** The expiry asked for and the vault's time it is not after, so the Agent can offer a later one (I11). */
      readonly expiresAt: Instant;
      readonly now: Instant;
    };

export type FinalizeRejection =
  | { readonly kind: "not_prepared" }
  | { readonly kind: "not_the_preparing_agent" }
  | { readonly kind: "ceremony_window_passed" }
  | { readonly kind: "body_changed" }
  | { readonly kind: "attestation_invalid" };

export type NotFinalized = { readonly kind: "not_finalized" };
