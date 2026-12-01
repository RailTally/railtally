// Undo only what is still as the import left it (L2 review C4). An update import, and the
// JMRI roster and Ops imports, change fields on items that already existed; their batch keeps
// what each field held before and (since 0.5.1) what the import wrote. Undo puts a field back
// only while it still holds what the import wrote: anything changed since (by hand, or by a
// later import) stays as it is now, and the undo preview says so. Batches from before 0.5.1
// have no record of what they wrote, so they are put back as before.

import type { Db } from '@railtally/db';
import { externalRefs, importBatches } from '@railtally/db/schema';
import { and, eq, gt, inArray } from 'drizzle-orm';
import { getItem, type ItemView } from '../items/service.ts';
import { messageText as T } from '../messages.ts';

export type Section = 'item' | 'equipment' | 'locomotive';
type Values = Record<string, unknown>;

/** A section of an item as the import patches see it ("acquired" is { on, precision }). */
export function currentSection(item: ItemView, section: Section): Values {
  if (section === 'equipment') return (item.equipment ?? {}) as Values;
  if (section === 'locomotive') return (item.locomotive ?? {}) as Values;
  return {
    ...(item as unknown as Values),
    acquired: item.acquiredOn ? { on: item.acquiredOn, precision: item.acquiredPrecision } : null,
  };
}

/** What these fields hold now, to compare with at undo. */
export function snapshot(values: Values, keys: string[]): Values {
  return Object.fromEntries(keys.map((k) => [k, values[k] ?? null]));
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The part of `before` that can go back: fields that still hold what the import wrote
 * (`after`). Without `after` (an older batch), all of it.
 */
export function stillAsImported<T extends object>(
  before: T,
  after: Values | undefined,
  now: Values,
): { patch: Partial<T>; changed: string[] } {
  if (!after) return { patch: before, changed: [] };
  const patch: Values = {};
  const changed: string[] = [];
  for (const [k, v] of Object.entries(before)) {
    if (same(now[k], after[k])) patch[k] = v;
    else changed.push(k);
  }
  return { patch: patch as Partial<T>, changed };
}

/** The undo preview's line for an item with fields changed since the import. */
export function changedSinceKept(db: Db, collectionId: string, itemId: string, fields: number) {
  let name: string | null = null;
  try {
    name = getItem(db, collectionId, itemId).name;
  } catch {
    // gone: no name to show
  }
  return { type: 'item' as const, id: itemId, name, reason: T('import.kept.changedSince', { count: fields }) };
}

/**
 * For a JMRI roster or Ops batch: items whose fields changed since, and how many fields
 * (the preview's list, and what undo leaves alone).
 */
export function jmriChangedSince(
  db: Db,
  collectionId: string,
  batch: typeof importBatches.$inferSelect,
  section: 'equipment' | 'locomotive',
): Map<string, number> {
  const s = batch.summary as { before?: { itemId: string; before: Values; after?: Values }[] };
  const out = new Map<string, number>();
  for (const b of s.before ?? []) {
    try {
      const item = getItem(db, collectionId, b.itemId);
      if (item.deletedAt !== null) continue;
      const { changed } = stillAsImported(b.before, b.after, currentSection(item, section));
      if (changed.length) out.set(b.itemId, changed.length);
    } catch {
      // gone
    }
  }
  return out;
}

/** JMRI links a later, still-applied JMRI import changed or made: undo leaves them alone. */
export function linksTouchedLater(db: Db, batch: typeof importBatches.$inferSelect): Set<string> {
  const later = db
    .select({ summary: importBatches.summary })
    .from(importBatches)
    .where(
      and(
        eq(importBatches.collectionId, batch.collectionId),
        eq(importBatches.status, 'applied'),
        gt(importBatches.appliedAt, batch.appliedAt ?? 0),
      ),
    )
    .all();
  const out = new Set<string>();
  for (const b of later) {
    const s = b.summary as { linksBefore?: { refId: string }[]; linksCreated?: string[] };
    for (const l of s.linksBefore ?? []) out.add(l.refId);
    for (const id of s.linksCreated ?? []) out.add(id);
  }
  return out;
}

/** Of the JMRI links an import made, those Undo removes: not the ones on items it keeps. */
export function linksToRemove(db: Db, collectionId: string, ids: string[], keep: ReadonlySet<string>): string[] {
  if (ids.length === 0 || keep.size === 0) return ids;
  return db
    .select({ id: externalRefs.id, targetId: externalRefs.targetId })
    .from(externalRefs)
    .where(and(eq(externalRefs.collectionId, collectionId), inArray(externalRefs.id, ids)))
    .all()
    .filter((r) => !keep.has(r.targetId))
    .map((r) => r.id);
}
