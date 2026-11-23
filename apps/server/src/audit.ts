// Append-only change history (docs/data-model.md §8 `audit_log`).
// Moves to packages/core once that exists; every write path will use it.

import { type Db, schema } from '@railtally/db';
import type { ACTOR_KINDS, AUDIT_ACTIONS } from '@railtally/shared';

export interface AuditEntry {
  collectionId: string;
  actorKind: (typeof ACTOR_KINDS)[number];
  actorUserId?: string | null;
  actorTokenId?: string | null;
  action: (typeof AUDIT_ACTIONS)[number];
  targetType: string;
  targetId: string;
  changes?: Record<string, [unknown, unknown]>;
  requestId?: string | null;
}

export function writeAudit(db: Db, entry: AuditEntry): void {
  db.insert(schema.auditLog)
    .values({
      collectionId: entry.collectionId,
      occurredAt: Date.now(),
      actorKind: entry.actorKind,
      actorUserId: entry.actorUserId ?? null,
      actorTokenId: entry.actorTokenId ?? null,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId,
      changes: entry.changes ?? {},
      requestId: entry.requestId ?? null,
    })
    .run();
}
