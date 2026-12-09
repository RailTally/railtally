// §8 Integrations & data safety

import {
  ACTOR_KINDS,
  AUDIT_ACTIONS,
  EXTERNAL_SYSTEMS,
  IMPORT_ROW_ACTIONS,
  IMPORT_SOURCE_KINDS,
  IMPORT_STATUSES,
} from '@railtally/shared';
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { apiTokens, collections, standardColumns, users } from './accounts.ts';
import { attachments } from './files.ts';
import { autoChecks, createdAt, id, type JsonObject, json, updatedAt } from './helpers.ts';

export const externalRefs = sqliteTable(
  'external_refs',
  {
    id: id(),
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    system: text({ enum: EXTERNAL_SYSTEMS }).notNull(),
    /** Which JMRI profile/layout; empty string when not applicable. */
    profile: text().notNull().default(''),
    /** Polymorphic on purpose (community IDs attach to many tables); core checks the target exists. */
    targetType: text().notNull(),
    targetId: text().notNull(),
    externalId: text().notNull(),
    exportSuffix: text(),
    lastSyncedAt: integer(),
    lastFingerprint: text(),
    /** Fields RailTally doesn't model, kept so a round trip loses nothing. */
    extra: json<JsonObject>()
      .notNull()
      .$defaultFn(() => ({})),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...autoChecks('external_refs', t),
    uniqueIndex('external_refs_uq').on(t.collectionId, t.system, t.profile, t.externalId),
    index('external_refs_target_idx').on(t.targetType, t.targetId),
  ],
);

export const importMappings = sqliteTable(
  'import_mappings',
  {
    ...standardColumns(),
    name: text().notNull(),
    sourceKind: text({ enum: IMPORT_SOURCE_KINDS }).notNull(),
    sheetName: text(),
    headerFingerprint: text(),
    config: json<JsonObject>().notNull(),
  },
  (t) => [
    ...autoChecks('import_mappings', t),
    index('import_mappings_fingerprint_idx').on(t.collectionId, t.headerFingerprint),
  ],
);

export const importBatches = sqliteTable(
  'import_batches',
  {
    ...standardColumns(),
    sourceKind: text({ enum: IMPORT_SOURCE_KINDS }).notNull(),
    sourceFilename: text(),
    sourceAttachmentId: text().references(() => attachments.id),
    mappingId: text().references(() => importMappings.id),
    status: text({ enum: IMPORT_STATUSES }).notNull().default('previewed'),
    summary: json<JsonObject>()
      .notNull()
      .$defaultFn(() => ({})),
    appliedAt: integer(),
    undoneAt: integer(),
    /**
     * Chosen by the browser for one preview (a UUID), so an import sent again after its reply was
     * lost returns the first one instead of importing twice (unique per collection; 2026-12-09).
     */
    requestId: text(),
  },
  (t) => [
    ...autoChecks('import_batches', t),
    index('import_batches_collection_idx').on(t.collectionId),
    uniqueIndex('import_batches_collection_request_uq').on(t.collectionId, t.requestId),
  ],
);

/** One row per record an import touched. Powers undo and "which spreadsheet row made this". */
export const importBatchRows = sqliteTable(
  'import_batch_rows',
  {
    id: id(),
    batchId: text()
      .notNull()
      .references(() => importBatches.id),
    targetType: text().notNull(),
    targetId: text().notNull(),
    action: text({ enum: IMPORT_ROW_ACTIONS }).notNull(),
    sourceSheet: text(),
    sourceRow: integer(),
  },
  (t) => [
    ...autoChecks('import_batch_rows', t),
    index('import_batch_rows_batch_idx').on(t.batchId),
    index('import_batch_rows_target_idx').on(t.targetType, t.targetId),
  ],
);

/** Append-only change history. */
export const auditLog = sqliteTable(
  'audit_log',
  {
    id: id(),
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    occurredAt: integer().notNull(),
    actorKind: text({ enum: ACTOR_KINDS }).notNull(),
    actorUserId: text().references(() => users.id),
    actorTokenId: text().references(() => apiTokens.id),
    action: text({ enum: AUDIT_ACTIONS }).notNull(),
    targetType: text().notNull(),
    targetId: text().notNull(),
    changes: json<Record<string, [unknown, unknown]>>()
      .notNull()
      .$defaultFn(() => ({})),
    requestId: text(),
  },
  (t) => [
    ...autoChecks('audit_log', t),
    index('audit_log_target_idx').on(t.collectionId, t.targetType, t.targetId),
    index('audit_log_time_idx').on(t.collectionId, t.occurredAt),
  ],
);

/** Offline outbox idempotency: a replayed op returns its stored result instead of duplicating. */
export const clientOps = sqliteTable(
  'client_ops',
  {
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    clientOpId: text().notNull(),
    opKind: text().notNull(),
    result: json<JsonObject>().notNull(),
    appliedAt: integer().notNull(),
  },
  (t) => [...autoChecks('client_ops', t), primaryKey({ columns: [t.collectionId, t.clientOpId] })],
);
