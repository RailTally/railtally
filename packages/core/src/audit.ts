// Append-only change history (docs/data-model.md §8 `audit_log`). Every write path in
// core records what it did here.

import type { Db } from '@railtally/db';
import { auditLog } from '@railtally/db/schema';
import type { ACTOR_KINDS, AUDIT_ACTIONS } from '@railtally/shared';

/** Who is making a change. Passed into every core write function. */
export interface Actor {
  kind: (typeof ACTOR_KINDS)[number];
  userId?: string | null;
  tokenId?: string | null;
}

export const SYSTEM_ACTOR: Actor = { kind: 'system' };

export interface AuditEntry {
  collectionId: string;
  actor: Actor;
  action: (typeof AUDIT_ACTIONS)[number];
  targetType: string;
  targetId: string;
  changes?: Record<string, [unknown, unknown]>;
  requestId?: string | null;
}

export function writeAudit(db: Db, entry: AuditEntry): void {
  db.insert(auditLog)
    .values({
      collectionId: entry.collectionId,
      occurredAt: Date.now(),
      actorKind: entry.actor.kind,
      actorUserId: entry.actor.userId ?? null,
      actorTokenId: entry.actor.tokenId ?? null,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId,
      changes: entry.changes ?? {},
      requestId: entry.requestId ?? null,
    })
    .run();
}

/** Field-by-field before/after for the audit log, only for fields that changed. */
export function diffFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  fields: string[],
): Record<string, [unknown, unknown]> {
  const changes: Record<string, [unknown, unknown]> = {};
  for (const f of fields) {
    if (JSON.stringify(before[f]) !== JSON.stringify(after[f])) changes[f] = [before[f] ?? null, after[f] ?? null];
  }
  return changes;
}
