import { asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  blob,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import { groupBy, invariant } from "es-toolkit";

import type {
  Format,
  HandwrittenSignatureId,
  Hash,
  Instant,
  PrincipalId,
  PrincipalKind,
  Side,
  SourceDocumentId,
  SourceDocumentKind,
} from "@paper-vault/validators";

import type { Db } from "../database.ts";
import type {
  HandwrittenSignature,
  Principal,
  SourceDocument,
} from "./model.ts";

export type PrincipalStore = {
  readonly add: (principal: Principal) => void;
  readonly find: (id: PrincipalId) => Principal | undefined;
  readonly all: () => readonly Principal[];
};

export type SourceDocumentStore = {
  /** `sealed` holds one ciphertext for each of the document's files, in their order. */
  readonly add: (
    document: SourceDocument,
    sealed: readonly Uint8Array[],
  ) => void;
  readonly find: (id: SourceDocumentId) => SourceDocument | undefined;
  readonly ofPrincipal: (id: PrincipalId) => readonly SourceDocument[];
  readonly sealed: (id: SourceDocumentId) => readonly Uint8Array[];
};

export type HandwrittenSignatureStore = {
  readonly add: (signature: HandwrittenSignature, sealed: Uint8Array) => void;
  readonly find: (
    id: HandwrittenSignatureId,
  ) => HandwrittenSignature | undefined;
  /** Latest first. */
  readonly ofPrincipal: (id: PrincipalId) => readonly HandwrittenSignature[];
  readonly sealed: (id: HandwrittenSignatureId) => Uint8Array | undefined;
};

export const principals = sqliteTable("custody_principals", {
  id: text().primaryKey().$type<PrincipalId>(),
  kind: text().notNull().$type<PrincipalKind>(),
  name: text().notNull(),
  createdAt: text().notNull().$type<Instant>(),
});

export const sourceDocuments = sqliteTable(
  "custody_source_documents",
  {
    id: text().primaryKey().$type<SourceDocumentId>(),
    principalId: text().notNull().$type<PrincipalId>(),
    kind: text().notNull().$type<SourceDocumentKind>(),
    label: text().notNull(),
    contentHash: text().notNull().$type<Hash>(),
    depositedAt: text().notNull().$type<Instant>(),
  },
  (table) => [
    index("custody_source_documents_principal").on(
      table.principalId,
      table.depositedAt,
    ),
  ],
);

export const sourceFiles = sqliteTable(
  "custody_source_files",
  {
    sourceDocumentId: text().notNull().$type<SourceDocumentId>(),
    position: integer().notNull(),
    side: text().notNull().$type<Side>(),
    format: text().notNull().$type<Format>(),
    contentHash: text().notNull().$type<Hash>(),
    sizeBytes: integer().notNull(),
    rectifiedFrom: text().$type<Hash>(),
    sealed: blob({ mode: "buffer" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sourceDocumentId, table.position] }),
  ],
);

export const handwrittenSignatures = sqliteTable(
  "custody_handwritten_signatures",
  {
    id: text().primaryKey().$type<HandwrittenSignatureId>(),
    principalId: text().notNull().$type<PrincipalId>(),
    label: text().notNull(),
    hash: text().notNull().$type<Hash>(),
    capturedAt: text().notNull().$type<Instant>(),
    sealed: blob({ mode: "buffer" }).notNull(),
  },
  (table) => [
    index("custody_handwritten_signatures_principal").on(
      table.principalId,
      table.capturedAt,
    ),
  ],
);

export const principalStore = (db: Db): PrincipalStore => ({
  add: (principal) => {
    db.insert(principals).values(principal).run();
  },
  find: (id) => db.select().from(principals).where(eq(principals.id, id)).get(),
  all: () =>
    db.select().from(principals).orderBy(asc(principals.createdAt)).all(),
});

const withFiles = (
  db: Db,
  rows: readonly (typeof sourceDocuments.$inferSelect)[],
): readonly SourceDocument[] => {
  const files = groupBy(
    db
      .select({
        sourceDocumentId: sourceFiles.sourceDocumentId,
        side: sourceFiles.side,
        format: sourceFiles.format,
        contentHash: sourceFiles.contentHash,
        sizeBytes: sourceFiles.sizeBytes,
        rectifiedFrom: sourceFiles.rectifiedFrom,
      })
      .from(sourceFiles)
      .where(
        inArray(
          sourceFiles.sourceDocumentId,
          rows.map((row) => row.id),
        ),
      )
      .orderBy(asc(sourceFiles.sourceDocumentId), asc(sourceFiles.position))
      .all(),
    (file) => file.sourceDocumentId,
  );
  return rows.map((row) => ({
    ...row,
    files: (files[row.id] ?? []).map(
      ({ sourceDocumentId: _id, rectifiedFrom, ...file }) =>
        rectifiedFrom === null ? file : { ...file, rectifiedFrom },
    ),
  }));
};

export const sourceDocumentStore = (db: Db): SourceDocumentStore => ({
  add: ({ files, ...document }, sealed) => {
    db.insert(sourceDocuments).values(document).run();
    db.insert(sourceFiles)
      .values(
        files.map((file, position) => {
          const ciphertext = sealed[position];
          invariant(
            ciphertext !== undefined,
            `${document.id} has no ciphertext for file ${String(position)}`,
          );
          return {
            ...file,
            sourceDocumentId: document.id,
            position,
            sealed: Buffer.from(ciphertext),
          };
        }),
      )
      .run();
  },
  find: (id) =>
    withFiles(
      db,
      db.select().from(sourceDocuments).where(eq(sourceDocuments.id, id)).all(),
    ).at(0),
  ofPrincipal: (principalId) =>
    withFiles(
      db,
      db
        .select()
        .from(sourceDocuments)
        .where(eq(sourceDocuments.principalId, principalId))
        .orderBy(asc(sourceDocuments.depositedAt), sql`rowid`)
        .all(),
    ),
  sealed: (id) =>
    db
      .select({ sealed: sourceFiles.sealed })
      .from(sourceFiles)
      .where(eq(sourceFiles.sourceDocumentId, id))
      .orderBy(asc(sourceFiles.position))
      .all()
      .map((file) => file.sealed),
});

const toHandwrittenSignature = ({
  sealed: _sealed,
  ...signature
}: typeof handwrittenSignatures.$inferSelect): HandwrittenSignature =>
  signature;

export const handwrittenSignatureStore = (
  db: Db,
): HandwrittenSignatureStore => ({
  add: (signature, sealed) => {
    db.insert(handwrittenSignatures)
      .values({ ...signature, sealed: Buffer.from(sealed) })
      .run();
  },
  find: (id) => {
    const row = db
      .select()
      .from(handwrittenSignatures)
      .where(eq(handwrittenSignatures.id, id))
      .get();
    return row && toHandwrittenSignature(row);
  },
  ofPrincipal: (principalId) =>
    db
      .select()
      .from(handwrittenSignatures)
      .where(eq(handwrittenSignatures.principalId, principalId))
      .orderBy(desc(handwrittenSignatures.capturedAt), sql`rowid desc`)
      .all()
      .map(toHandwrittenSignature),
  sealed: (id) =>
    db
      .select({ sealed: handwrittenSignatures.sealed })
      .from(handwrittenSignatures)
      .where(eq(handwrittenSignatures.id, id))
      .get()?.sealed,
});
