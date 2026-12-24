import type {
  Actor,
  Hash,
  Instant,
  KeyId,
  PublicKey,
  RequestMessage,
  RequestSignature,
  SignedRequest,
} from "@paper-vault/validators";

import type { Result, UnitOfWork } from "../result.ts";
import type {
  AgentKey,
  AgentKeyEvent,
  AuthenticationRejection,
  KeyAlreadyRegistered,
  NotRegistered,
  Registered,
  Revoked,
} from "./model.ts";
import type { AgentKeyStore, NonceStore } from "./repositories.ts";
import { err, gen, ok, unwrap } from "../result.ts";
import {
  agentKeyEvent,
  checkRequest,
  decideRegister,
  decideRevoke,
  nonceExpiry,
} from "./services.ts";

export type AccessPorts = {
  readonly agentKeys: AgentKeyStore;
  readonly nonces: NonceStore;
  readonly keyIdOf: (key: PublicKey) => KeyId;
  readonly hashInput: (input: unknown) => Hash;
  readonly verifyRequest: (
    message: RequestMessage,
    signature: RequestSignature,
    agentKey: PublicKey,
  ) => boolean;
  readonly vaultKey: PublicKey;
  /** Whose vault this is. Whoami reports it (A8). */
  readonly principalName: string;
  /** The vault's setting that Issuance writes when an Agent gives no overlay lines. Whoami reports it (A6). */
  readonly defaultCertification: readonly string[];
  /** The IANA time zone whose clocks a copy's dates are written on. Whoami reports it (A9). */
  readonly timeZone: string;
  readonly record: (event: AgentKeyEvent) => unknown;
  readonly unitOfWork: UnitOfWork;
  readonly clock: () => Instant;
  readonly requestWindowMs: number;
};

const OPERATOR: Actor = { kind: "operator" };

export const registerAgentKey =
  (ports: AccessPorts) =>
  (command: {
    readonly name: string;
    readonly publicKey: PublicKey;
  }): Result<Registered, KeyAlreadyRegistered> =>
    ports.unitOfWork(() =>
      gen(function* () {
        const keyId = ports.keyIdOf(command.publicKey);
        const agent = yield* unwrap(
          decideRegister(ports.agentKeys.find(keyId), {
            state: "registered",
            keyId,
            name: command.name,
            publicKey: command.publicKey,
            registeredAt: ports.clock(),
          }),
        );
        ports.agentKeys.save(agent);
        ports.record(agentKeyEvent(agent, OPERATOR));
        return agent;
      }),
    );

export const revokeAgentKey =
  (ports: AccessPorts) =>
  (keyId: KeyId): Result<Revoked, NotRegistered> =>
    ports.unitOfWork(() =>
      gen(function* () {
        const agent = yield* unwrap(
          decideRevoke(ports.agentKeys.find(keyId), ports.clock()),
        );
        ports.agentKeys.save(agent);
        ports.record(agentKeyEvent(agent, OPERATOR));
        return agent;
      }),
    );

export const listAgentKeys = (ports: AccessPorts) => (): readonly AgentKey[] =>
  ports.agentKeys.all();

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
          checkRequest(ports.agentKeys.find(signed.keyId), {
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

/** What the vault tells the Agent whose request it accepted. */
export const whoami =
  (ports: AccessPorts) =>
  ({ name, keyId }: Registered) => ({
    name,
    keyId,
    principalName: ports.principalName,
    vault: { keyId: ports.keyIdOf(ports.vaultKey), publicKey: ports.vaultKey },
    defaultCertification: ports.defaultCertification,
    timeZone: ports.timeZone,
  });
