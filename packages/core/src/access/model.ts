import type {
  Actor,
  AgentId,
  Capability,
  Instant,
  KeyId,
  PrincipalId,
  PublicKey,
} from "@paper-vault/validators";

type Named = {
  readonly id: AgentId;
  readonly name: string;
  readonly publicKey: PublicKey;
  readonly keyId: KeyId;
  readonly registeredAt: Instant;
};

export type Registered = Named & { readonly state: "registered" };

export type Revoked = Named & {
  readonly state: "revoked";
  readonly revokedAt: Instant;
};

export type Agent = Registered | Revoked;

export type AgentEvent =
  | {
      readonly type: "AgentRegistered";
      readonly actor: Actor;
      readonly details: { readonly agentId: AgentId; readonly keyId: KeyId };
    }
  | {
      readonly type: "AgentRevoked";
      readonly actor: Actor;
      readonly details: { readonly agentId: AgentId };
    };

export type KeyAlreadyRegistered = { readonly kind: "key_already_registered" };

export type NotRegistered = { readonly kind: "not_registered" };

/** The Capabilities one Agent holds for one Principal. An empty set is no Grant. */
export type Grant = {
  readonly agentId: AgentId;
  readonly principalId: PrincipalId;
  readonly capabilities: readonly Capability[];
};

export type GrantReplaced = {
  readonly type: "GrantReplaced";
  readonly actor: Actor;
  readonly details: {
    readonly agentId: AgentId;
    readonly principalId: PrincipalId;
    readonly capabilities: readonly Capability[];
  };
};

export type SetGrantRejection =
  | { readonly kind: "agent_not_registered" }
  | { readonly kind: "principal_not_found" };

export type AuthenticationRejection =
  | { readonly kind: "unknown_key" }
  | { readonly kind: "agent_revoked" }
  | { readonly kind: "stale_request" }
  | { readonly kind: "signature_invalid" }
  | { readonly kind: "nonce_reused" };
