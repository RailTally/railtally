// Repeated import requests (Codex adversarial review 2026-12-09, batch 4): an import sent again
// after its reply was lost is answered with the first one instead of importing twice.

import type { Db } from '@railtally/db';
import { importBatches } from '@railtally/db/schema';
import { and, eq } from 'drizzle-orm';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';

type BatchRow = typeof importBatches.$inferSelect;

export interface ApplyRequest {
  id: string;
  fingerprint: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The import already applied for this request, or null for a new one. The same id sent with
 * a different sheet or mapping is a mistake, never a quiet "done".
 */
export function replayedImport(db: Db, collectionId: string, request: ApplyRequest | undefined): BatchRow | null {
  if (!request) return null;
  if (!UUID.test(request.id)) throw new CoreError('validation_failed', msg('import.requestIdInvalid'));
  const batch = db
    .select()
    .from(importBatches)
    .where(and(eq(importBatches.collectionId, collectionId), eq(importBatches.requestId, request.id)))
    .get();
  if (!batch) return null;
  if ((batch.summary as { requestFingerprint?: string }).requestFingerprint !== request.fingerprint) {
    throw new CoreError('validation_failed', msg('import.requestReused'));
  }
  return batch;
}
