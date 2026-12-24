import type { Actor, Instant, KeyId, PublicKey } from "@paper-vault/validators";

type Keyed = {
  readonly keyId: KeyId;
  readonly name: string;
  readonly publicKey: PublicKey;
  readonly registeredAt: Instant;
};

export type Registered = Keyed & { readonly state: "registered" };

export type Revoked = Keyed & {
  readonly state: "revoked";
  readonly revokedAt: Instant;
};

/** One key an agent signs with. A registered one may use everything in the vault; a revoked one stays on record, because Statements and Entries name it. */
export type AgentKey = Registered | Revoked;

export type AgentKeyEvent = {
  readonly type: "AgentKeyRegistered" | "AgentKeyRevoked";
  readonly actor: Actor;
  readonly details: { readonly keyId: KeyId };
};

export type KeyAlreadyRegistered = { readonly kind: "key_already_registered" };

export type NotRegistered = { readonly kind: "not_registered" };

export type AuthenticationRejection =
  | { readonly kind: "unknown_key" }
  | { readonly kind: "agent_key_revoked" }
  | { readonly kind: "stale_request" }
  | { readonly kind: "signature_invalid" }
  | { readonly kind: "nonce_reused" };
