import { invariant } from "es-toolkit";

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
import { agentKeyStore, nonceStore } from "@paper-vault/core/access";
import { ledgerStore, record } from "@paper-vault/core/audit";
import {
  handwrittenSignatureStore,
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
  digitalSealOf,
  fromBase64Url,
  hash,
  hashEntry,
  hashInput,
  hashStatement,
  keyIdOf,
  mintHandwrittenSignatureId,
  mintIssuanceId,
  mintSourceDocumentId,
  open,
  publicKeyOf,
  readDigitalSeal,
  readPdfSignature,
  seal,
  signPdfBytes,
  vaultCertificateOf,
  verifyAttestation,
  verifyRequest,
} from "@paper-vault/crypto";
import { qrCodesIn, rectifySheet, rectifySide } from "@paper-vault/imaging";
import {
  composeBody,
  inspect,
  pdfSignatureIn,
  signPdf,
} from "@paper-vault/pdf";
import { instantOf } from "@paper-vault/validators";

import type { KeyFile, Settings } from "./vault-home.ts";
import { outboxIn } from "./outbox.ts";
import { pathsOf, readVaultHome } from "./vault-home.ts";

const CEREMONY_WINDOW_MS = 10 * 60 * 1000;
const REQUEST_WINDOW_MS = 5 * 60 * 1000;

const clock = () => instantOf(Date.now());

/** All a Verifier needs: no vault, no key, no account, no network. */
export const offlinePorts: OfflinePorts = {
  pdfSignatureIn,
  readPdfSignature,
  qrCodesIn,
  readDigitalSeal,
  keyIdOf,
  clock,
};

/**
 * The composition root. Every adapter meets its port here and nowhere
 * else, and this is the only place that calls Custody's
 * `releaseSourceDocument` and `releaseInk`.
 */
const wire = (home: string, keys: KeyFile, settings: Settings) => {
  const paths = pathsOf(home);
  const { db, unitOfWork, close } = openDatabase(paths.database);
  const masterKey = fromBase64Url(keys.masterKey);
  const { name: principalName } = settings.principal;
  const privateKey = keys.vaultPrivateKey;
  const vaultKey = publicKeyOf(privateKey);
  const vaultKeyId = keyIdOf(vaultKey);
  const certificate = vaultCertificateOf({
    privateKey,
    principalName,
    keyCreatedAt: keys.vaultKeyCreatedAt,
  });

  const audit: AuditPorts = { ledger: ledgerStore(db), hashEntry, clock };
  const recordEvent = record(audit);
  const sourceDocuments = sourceDocumentStore(db);
  const handwrittenSignatures = handwrittenSignatureStore(db);
  const issuances = issuanceStore(db);

  const access: AccessPorts = {
    agentKeys: agentKeyStore(db),
    nonces: nonceStore(db),
    keyIdOf,
    hashInput,
    verifyRequest,
    vaultKeyId,
    principalName,
    defaultCertification: settings.defaultCertification,
    timeZone: settings.timeZone,
    record: recordEvent,
    unitOfWork,
    clock,
    requestWindowMs: REQUEST_WINDOW_MS,
  };

  const custody: CustodyPorts = {
    sourceDocuments,
    handwrittenSignatures,
    seal: (binding, plaintext) => seal(masterKey, binding, plaintext),
    open: (binding, sealed) => open(masterKey, binding, sealed),
    hash,
    inspect,
    rectifySheet,
    rectifySide,
    record: recordEvent,
    unitOfWork,
    clock,
    mintSourceDocumentId,
    mintHandwrittenSignatureId,
  };

  const issuance: IssuancePorts = {
    issuances,
    outbox: outboxIn(paths.outbox),
    sourceDocument: sourceDocuments.find,
    handwrittenSignature: handwrittenSignatures.find,
    composeBody: async (draft, sourceDocumentId) => {
      const released = releaseSourceDocument(custody)(sourceDocumentId);
      invariant(
        released !== undefined,
        `${sourceDocumentId} is not in the vault`,
      );
      const digitalSeal = digitalSealOf(
        digitalSealMessageOf(draft, principalName, released.document.kind),
        privateKey,
      );
      const body = await composeBody({
        statement: draft,
        source: released.files,
        ink:
          draft.handwrittenSignature &&
          releaseInk(custody)(draft.handwrittenSignature.id),
        principalName,
        timeZone: settings.timeZone,
        digitalSeal,
      });
      return { ...body, digitalSeal };
    },
    signPdf: ({ bytes, digitalSeal }, signedAt) =>
      signPdf(bytes, {
        name: principalName,
        signedAt,
        digitalSeal,
        sign: (signedBytes) =>
          signPdfBytes(signedBytes, { privateKey, certificate }),
      }),
    record: recordEvent,
    unitOfWork,
    clock,
    mintIssuanceId,
    vaultKeyId,
    principalId: settings.principal.id,
    hash,
    hashStatement,
    verifyAttestation,
    defaultCertification: settings.defaultCertification,
    timeZone: settings.timeZone,
    ceremonyWindowMs: CEREMONY_WINDOW_MS,
  };

  const verification: RegistryPorts = {
    ...offlinePorts,
    hash,
    registry: {
      vaultKey,
      issuance: (id) => {
        const found = issuances.find(id);
        return found === undefined || found.state === "prepared"
          ? undefined
          : { statement: found.statement, revoked: found.state === "revoked" };
      },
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
    vaultKeyId,
    settings,
    close,
  };
};

export type Vault = ReturnType<typeof wire>;

export const openVault = (
  home: string,
): Result<Vault, { readonly kind: "not_initialized" }> =>
  map(readVaultHome(home), ({ keys, settings }) => wire(home, keys, settings));
