import { attempt, invariant } from "es-toolkit";

import type { Ports } from "@paper-vault/api";
import type { AccessPorts } from "@paper-vault/core/access";
import type { AuditPorts } from "@paper-vault/core/audit";
import type { CustodyPorts } from "@paper-vault/core/custody";
import type { IssuancePorts } from "@paper-vault/core/issuance";
import type { Result } from "@paper-vault/core/result";
import type {
  OfflinePorts,
  RegistryPorts,
} from "@paper-vault/core/verification";
import type { EmbeddedProof } from "@paper-vault/validators";
import {
  agentStore,
  authorize,
  grantStore,
  nonceStore,
} from "@paper-vault/core/access";
import { ledgerStore, record } from "@paper-vault/core/audit";
import {
  handwrittenSignatureStore,
  principalStore,
  releaseInk,
  releaseSourceDocument,
  sourceDocumentStore,
} from "@paper-vault/core/custody";
import { openDatabase } from "@paper-vault/core/database";
import {
  digitalSealMessageOf,
  issuanceStore,
} from "@paper-vault/core/issuance";
import { map } from "@paper-vault/core/result";
import {
  canonicalBytes,
  countersign,
  digitalSealOf,
  fromBase64Url,
  hash,
  hashEntry,
  hashInput,
  hashStatement,
  keyIdOf,
  mintAgentId,
  mintHandwrittenSignatureId,
  mintIssuanceId,
  mintPrincipalId,
  mintSourceDocumentId,
  open,
  publicKeyOf,
  readDigitalSeal,
  seal,
  verifyAttestation,
  verifyCountersignature,
  verifyDigitalSeal,
  verifyRequest,
} from "@paper-vault/crypto";
import { qrCodesIn, rectify } from "@paper-vault/imaging";
import {
  composeBody,
  embedProof,
  extractProof,
  inspect,
} from "@paper-vault/pdf";
import { instantOf } from "@paper-vault/validators";

import type { KeyFile, Settings } from "./vault-home.ts";
import { outboxIn } from "./outbox.ts";
import { pathsOf, readVaultHome } from "./vault-home.ts";

const CEREMONY_WINDOW_MS = 10 * 60 * 1000;
const REQUEST_WINDOW_MS = 5 * 60 * 1000;

const embed = (body: Uint8Array, embedded: EmbeddedProof): Uint8Array =>
  embedProof(body, canonicalBytes(embedded));

const extract = (file: Uint8Array): unknown => {
  const embedded = extractProof(file);
  const [, value] = attempt(
    (): unknown => embedded && JSON.parse(new TextDecoder().decode(embedded)),
  );
  return value ?? undefined;
};

/** All a Verifier needs: no vault, no key, no account. */
export const offlinePorts: OfflinePorts = {
  extract,
  embed,
  hash,
  hashStatement,
  keyIdOf,
  verifyAttestation,
  verifyCountersignature,
};

/**
 * The composition root. Every adapter meets its port here and nowhere
 * else, and this is the only place that calls Custody's `release`.
 */
const wire = (home: string, keys: KeyFile, settings: Settings) => {
  const paths = pathsOf(home);
  const { db, unitOfWork, close } = openDatabase(paths.database);
  const clock = () => instantOf(Date.now());
  const masterKey = fromBase64Url(keys.masterKey);
  const vaultKey = publicKeyOf(keys.vaultPrivateKey);

  const audit: AuditPorts = { ledger: ledgerStore(db), hashEntry, clock };
  const recordEvent = record(audit);
  const principals = principalStore(db);
  const sourceDocuments = sourceDocumentStore(db);
  const handwrittenSignatures = handwrittenSignatureStore(db);
  const issuances = issuanceStore(db);

  const access: AccessPorts = {
    agents: agentStore(db),
    grants: grantStore(db),
    nonces: nonceStore(db),
    principalNameOf: (id) => principals.find(id)?.name,
    keyIdOf,
    hashInput,
    verifyRequest,
    vaultKey,
    defaultCertification: settings.defaultCertification,
    timeZone: settings.timeZone,
    record: recordEvent,
    unitOfWork,
    clock,
    mintAgentId,
    requestWindowMs: REQUEST_WINDOW_MS,
  };
  const authorizeActor = authorize(access);

  const custody: CustodyPorts = {
    principals,
    sourceDocuments,
    handwrittenSignatures,
    seal: (binding, plaintext) => seal(masterKey, binding, plaintext),
    open: (binding, sealed) => open(masterKey, binding, sealed),
    hash,
    inspect,
    rectify,
    authorize: authorizeActor,
    record: recordEvent,
    unitOfWork,
    clock,
    mintPrincipalId,
    mintSourceDocumentId,
    mintHandwrittenSignatureId,
  };

  const issuance: IssuancePorts = {
    issuances,
    outbox: outboxIn(paths.outbox),
    sourceDocument: sourceDocuments.find,
    handwrittenSignature: handwrittenSignatures.find,
    latestHandwrittenSignature: (principalId) =>
      handwrittenSignatures.ofPrincipal(principalId).at(0),
    composeBody: (draft, sourceDocumentId) => {
      const released = releaseSourceDocument(custody)(sourceDocumentId);
      invariant(
        released !== undefined,
        `${sourceDocumentId} is not in the vault`,
      );
      return composeBody({
        statement: draft,
        source: released.files,
        ink:
          draft.handwrittenSignature &&
          releaseInk(custody)(draft.handwrittenSignature.id),
        principalName: released.principal.name,
        timeZone: settings.timeZone,
        digitalSeal: digitalSealOf(
          digitalSealMessageOf(
            draft,
            released.principal.name,
            released.document.kind,
          ),
          keys.vaultPrivateKey,
        ),
      });
    },
    embed,
    authorize: authorizeActor,
    record: recordEvent,
    unitOfWork,
    clock,
    mintIssuanceId,
    vaultKey,
    keyIdOf,
    hash,
    hashStatement,
    verifyAttestation,
    countersign: (message) => countersign(message, keys.vaultPrivateKey),
    defaultCertification: settings.defaultCertification,
    timeZone: settings.timeZone,
    ceremonyWindowMs: CEREMONY_WINDOW_MS,
  };

  const verification: RegistryPorts = {
    ...offlinePorts,
    qrCodesIn,
    readDigitalSeal,
    verifyDigitalSeal: (message, seal) =>
      verifyDigitalSeal(message, seal, keys.vaultPrivateKey),
    registry: {
      vaultKey,
      signer: (keyId) => {
        const agent = access.agents.ofKey(keyId);
        return (
          agent && {
            registeredAt: agent.registeredAt,
            revokedAt: agent.state === "revoked" ? agent.revokedAt : undefined,
          }
        );
      },
      issuance: (id) => {
        const found = issuances.find(id);
        return found === undefined || found.state === "prepared"
          ? undefined
          : { statement: found.statement, revoked: found.state === "revoked" };
      },
      digitalSealMessage: (id) => {
        const found = issuances.find(id);
        const principal =
          found && custody.principals.find(found.statement.principalId);
        const document =
          found && custody.sourceDocuments.find(found.sourceDocumentId);
        return found === undefined ||
          found.state === "prepared" ||
          principal === undefined ||
          document === undefined
          ? undefined
          : digitalSealMessageOf(
              found.statement,
              principal.name,
              document.kind,
            );
      },
      entry: (index) => {
        const entry = audit.ledger.at(index);
        const issuanceId = entry?.event.details.issuanceId;
        return (
          entry && {
            hash: entry.hash,
            type: entry.event.type,
            issuanceId: typeof issuanceId === "string" ? issuanceId : undefined,
          }
        );
      },
      clock,
    },
  };

  const ports: Ports & { readonly audit: AuditPorts } = {
    access,
    audit,
    custody,
    issuance,
    verification,
  };
  return {
    ports,
    home,
    vaultKey,
    vaultKeyId: keyIdOf(vaultKey),
    settings,
    close,
  };
};

export type Vault = ReturnType<typeof wire>;

export const openVault = (
  home: string,
): Result<Vault, { readonly kind: "not_initialized" }> =>
  map(readVaultHome(home), ({ keys, settings }) => wire(home, keys, settings));
