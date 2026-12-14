import { invariant } from "es-toolkit";

import type {
  Actor,
  AgentId,
  Capability,
  Hash,
  Instant,
  KeyId,
  Need,
  PrincipalId,
  PublicKey,
  RequestMessage,
  RequestSignature,
  SignedRequest,
} from "@paper-vault/validators";

import type { Result, UnitOfWork } from "../result.ts";
import type {
  Agent,
  AgentEvent,
  AuthenticationRejection,
  Grant,
  GrantReplaced,
  KeyAlreadyRegistered,
  NotRegistered,
  Registered,
  Revoked,
  SetGrantRejection,
} from "./model.ts";
import type { AgentStore, GrantStore, NonceStore } from "./repositories.ts";
import { err, gen, ok, unwrap } from "../result.ts";
import {
  agentRegistered,
  agentRevoked,
  checkRequest,
  decideRegister,
  decideRevoke,
  decideSetGrant,
  grantReplaced,
  holds,
  nonceExpiry,
} from "./services.ts";

type AccessEvent = AgentEvent | GrantReplaced;

export type AccessPorts = {
  readonly agents: AgentStore;
  readonly grants: GrantStore;
  readonly nonces: NonceStore;
  // Custody's answer: undefined when no Principal has the id.
  readonly principalNameOf: (id: PrincipalId) => string | undefined;
  readonly keyIdOf: (key: PublicKey) => KeyId;
  readonly hashInput: (input: unknown) => Hash;
  readonly verifyRequest: (
    message: RequestMessage,
    signature: RequestSignature,
    agentKey: PublicKey,
  ) => boolean;
  readonly vaultKey: PublicKey;
  /** The vault's setting that Issuance writes when an Agent gives no overlay lines. Whoami reports it (A6). */
  readonly defaultCertification: readonly string[];
  /** The IANA time zone whose clocks a copy's dates are written on. Whoami reports it (A9). */
  readonly timeZone: string;
  readonly record: (event: AccessEvent) => unknown;
  readonly unitOfWork: UnitOfWork;
  readonly clock: () => Instant;
  readonly mintAgentId: () => AgentId;
  readonly requestWindowMs: number;
};

const OPERATOR: Actor = { kind: "operator" };

export const registerAgent =
  (ports: AccessPorts) =>
  (command: {
    readonly name: string;
    readonly publicKey: PublicKey;
  }): Result<Registered, KeyAlreadyRegistered> =>
    ports.unitOfWork(() =>
      gen(function* () {
        const keyId = ports.keyIdOf(command.publicKey);
        const agent = yield* unwrap(
          decideRegister(ports.agents.ofKey(keyId), {
            state: "registered",
            id: ports.mintAgentId(),
            name: command.name,
            publicKey: command.publicKey,
            keyId,
            registeredAt: ports.clock(),
          }),
        );
        ports.agents.save(agent);
        ports.record(agentRegistered(agent, OPERATOR));
        return agent;
      }),
    );

export const revokeAgent =
  (ports: AccessPorts) =>
  (id: AgentId): Result<Revoked, NotRegistered> =>
    ports.unitOfWork(() =>
      gen(function* () {
        const agent = yield* unwrap(
          decideRevoke(ports.agents.find(id), ports.clock()),
        );
        ports.agents.save(agent);
        ports.record(agentRevoked(agent, OPERATOR));
        return agent;
      }),
    );

export const listAgents = (ports: AccessPorts) => (): readonly Agent[] =>
  ports.agents.all();

export const setGrant =
  (ports: AccessPorts) =>
  (command: {
    readonly agentId: AgentId;
    readonly principalId: PrincipalId;
    readonly capabilities: readonly Capability[];
  }): Result<Grant, SetGrantRejection> =>
    ports.unitOfWork(() =>
      gen(function* () {
        const grant = yield* unwrap(
          decideSetGrant(
            ports.agents.find(command.agentId),
            ports.principalNameOf(command.principalId) !== undefined,
            command,
          ),
        );
        ports.grants.replace(grant);
        ports.record(grantReplaced(grant, OPERATOR));
        return grant;
      }),
    );

export const grantsOf =
  (ports: AccessPorts) =>
  (agentId: AgentId): readonly Grant[] =>
    ports.grants.ofAgent(agentId);

/**
 * Accepts a signed request once. The nonce is claimed last, and in the
 * same unit of work, so a request that fails any other test uses up nothing.
 */
export const authenticate =
  (ports: AccessPorts) =>
  (request: {
    readonly signed: SignedRequest;
    readonly path: string;
    readonly input: unknown;
  }): Result<Registered, AuthenticationRejection> => {
    const { signed } = request;
    const now = ports.clock();
    return ports.unitOfWork(() =>
      gen(function* () {
        const agent = yield* unwrap(
          checkRequest(ports.agents.ofKey(signed.keyId), {
            timestamp: signed.timestamp,
            now,
            requestWindowMs: ports.requestWindowMs,
            signatureVerifies: ({ publicKey }) =>
              ports.verifyRequest(
                {
                  keyId: signed.keyId,
                  path: request.path,
                  inputHash: ports.hashInput(request.input),
                  timestamp: signed.timestamp,
                  nonce: signed.nonce,
                },
                signed.signature,
                publicKey,
              ),
          }),
        );
        ports.nonces.forgetBefore(now);
        const isNew = ports.nonces.claim(
          signed.keyId,
          signed.nonce,
          nonceExpiry(signed.timestamp, ports.requestWindowMs),
        );
        yield* unwrap(isNew ? ok(undefined) : err({ kind: "nonce_reused" }));
        return agent;
      }),
    );
  };

export const authorize =
  (ports: AccessPorts) =>
  (actor: Actor, principalId: PrincipalId, need: Need): boolean =>
    actor.kind === "operator" ||
    holds(
      ports.agents.find(actor.agentId),
      ports.grants.find(actor.agentId, principalId),
      need,
    );

export type Whoami = {
  readonly agentId: AgentId;
  readonly name: string;
  readonly keyId: KeyId;
  readonly vault: { readonly keyId: KeyId; readonly publicKey: PublicKey };
  readonly grants: readonly {
    readonly principalId: PrincipalId;
    readonly principalName: string;
    readonly capabilities: readonly Capability[];
  }[];
  readonly defaultCertification: readonly string[];
  readonly timeZone: string;
};

export const whoami =
  (ports: AccessPorts) =>
  (agent: Registered): Whoami => ({
    agentId: agent.id,
    name: agent.name,
    keyId: agent.keyId,
    vault: { keyId: ports.keyIdOf(ports.vaultKey), publicKey: ports.vaultKey },
    grants: ports.grants
      .ofAgent(agent.id)
      .map(({ principalId, capabilities }) => {
        const principalName = ports.principalNameOf(principalId);
        // A Grant is set only for a Principal that exists, and none is removed.
        invariant(principalName !== undefined, `${principalId} has a Grant`);
        return { principalId, principalName, capabilities };
      }),
    defaultCertification: ports.defaultCertification,
    timeZone: ports.timeZone,
  });
