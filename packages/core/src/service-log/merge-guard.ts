// Kept apart from service.ts, which reference merge can't import without an import cycle.

import type { Db } from '@railtally/db';
import { serviceJobs } from '@railtally/db/schema';
import { and, eq, isNull } from 'drizzle-orm';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';

/** Merging a job's wanted tag into its left-out one (or the reverse) would leave it covering nothing. */
export function assertTagsMergeable(db: Db, collectionId: string, loserId: string, winnerId: string): void {
  const pair = new Set([loserId, winnerId]);
  const job = db
    .select()
    .from(serviceJobs)
    .where(and(eq(serviceJobs.collectionId, collectionId), isNull(serviceJobs.deletedAt)))
    .all()
    .find((j) => j.tagId !== null && j.excludeTagId !== null && pair.has(j.tagId) && pair.has(j.excludeTagId));
  if (job) throw new CoreError('merge_invalid', msg('serviceLog.tagMergeJob', { name: job.name }));
}
