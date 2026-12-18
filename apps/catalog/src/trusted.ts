// Trusted keys (docs/community-catalog.md §6.4; the maintainer, 2026-12-18). The maintainer can
// trust a submit key on the Senders page. What a trusted key sends (new products, corrections and
// series) is approved the moment it arrives, through the same approval a reviewer's click runs,
// so every check still applies. Anything a check flags, or that a person must pick, waits in the
// Review queue as usual:
//
// - a product or series that is probably already in the catalog (`duplicate_of`, and checked
//   again just before approving, since an earlier group of the same send may be published by then);
// - a list entry the catalog doesn't know (`unlisted`): someone has to pick it or leave it out;
// - a correction to a product that changed since the sender's copy (the reviewer sees both);
// - anything the approval itself refuses (a natural key taken, a piece withdrawn meanwhile, a
//   series changed since it was sent).
//
// Each group of a send (a pack and its new pieces) is decided on its own, so one flagged group
// doesn't hold up the rest. Nothing is ever edited: what was sent is what is published.

import type { CatalogDb } from './db.ts';
import { getPublicProduct } from './products.ts';
import type { References } from './references.ts';
import { approveGroups, type Reviewer, reviewBatch, type SubmissionRow } from './review.ts';
import { approveSeries, waitingSeriesSubmission } from './series.ts';
import { currentDuplicate, keyReference, type Unlisted } from './submissions.ts';

/** Who the audit log and the submission say approved it: the key, by its reference. */
function trustedReviewer(keyId: string): Reviewer {
  return { id: null, username: `trusted key ${keyReference(keyId)}` };
}

function isTrusted(db: CatalogDb, keyId: string): boolean {
  const key = db.prepare('SELECT blocked_at, trusted_at FROM submitter_keys WHERE id = ?').get(keyId) as
    | { blocked_at: number | null; trusted_at: number | null }
    | undefined;
  return Boolean(key && key.trusted_at !== null && key.blocked_at === null);
}

/** Something a person should look at before it's published. */
function flagged(db: CatalogDb, s: SubmissionRow): boolean {
  if (s.duplicate_of !== null || (JSON.parse(s.unlisted) as Unlisted[]).length > 0) return true;
  const dupe = currentDuplicate(db, s.id);
  if (dupe !== null) {
    // Shown to the reviewer as for any probable duplicate.
    db.prepare('UPDATE submissions SET duplicate_of = ? WHERE id = ?').run(dupe, s.id);
    return true;
  }
  if (s.kind !== 'update') return false;
  const current = s.product_id ? getPublicProduct(db, s.product_id) : null;
  return !current || current === 'withdrawn' || current.id !== s.product_id || current.revision !== s.base_revision;
}

/**
 * Approves what still waits in a trusted key's send, group by group. Returns how many
 * submissions were approved and how many still wait. Does nothing for a key that isn't trusted.
 */
export function approveTrustedSend(
  db: CatalogDb,
  refs: References,
  keyId: string,
  batchId: string,
  now = Date.now(),
): { approved: number; waiting: number } {
  const batch = reviewBatch(db, batchId);
  if (!batch || batch.from.id !== keyId) return { approved: 0, waiting: 0 };
  const all = batch.groups.reduce((n, g) => n + g.submissions.length, 0);
  if (!isTrusted(db, keyId)) return { approved: 0, waiting: all };
  let approved = 0;
  for (const g of batch.groups) {
    if (g.submissions.some((s) => flagged(db, s))) continue;
    const decision = approveGroups(db, refs, batchId, [g.groupId], trustedReviewer(keyId), {}, '', now);
    if (decision.ok) approved += decision.decided;
  }
  return { approved, waiting: all - approved };
}

/** Approves a trusted key's series send, unless it's flagged or refused. True when approved. */
export function approveTrustedSeries(db: CatalogDb, keyId: string, submissionId: string, now = Date.now()): boolean {
  const row = waitingSeriesSubmission(db, submissionId);
  if (!row || row.submitter_key_id !== keyId || row.duplicate_of !== null || !isTrusted(db, keyId)) return false;
  return approveSeries(db, submissionId, trustedReviewer(keyId), {}, '', now).ok;
}
