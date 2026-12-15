// Correcting a catalog entry's road name, number or mark (data-model §13 2026-12-14, W20).
//
// An item copies its product's factory road values when it is added ("As delivered", and
// "As it is now" from that). A later fix to the product (BLI 9475 is the product number; the
// loco is 701) would otherwise never reach the items. The fix goes to every item of the
// product that still shows the old value:
//
//  - delivered: when it still equals the product's old value (a used item typed in with its
//    own delivered values keeps them);
//  - current: only when it and delivered both still equal the old value and no modification
//    ever changed that field, so an item that was renumbered or relettered keeps its own (even
//    one renumbered back to the old number on purpose). This is a correction of what was copied, not a
//    change to the model, so it is not a modification (rule 8 is about real changes).
//
// Trashed items get it too, so a restore doesn't bring the typo back. Each item's history
// gets an entry saying it came from the catalog entry.
//
// The item's first modification of that field recorded the copied value as its "before" (a
// renumbering from 9475 to 9476): that one value is corrected too, so removing the renumbering
// later puts back 701, not the typo (Codex review of 8cb5ce8). Later modifications' values
// are deliberate and stay as they are, even when one reused the old number (review of 4d24c0b).

import type { Db } from '@railtally/db';
import { items, modifications, type products } from '@railtally/db/schema';
import { and, eq, isNull } from 'drizzle-orm';
import { writeAudit } from '../audit.ts';
import type { Context } from '../common.ts';
import { normalizeRoadNumber } from '../normalize.ts';
import { getReference } from '../reference/service.ts';

type ProductRow = typeof products.$inferSelect;
type ItemRow = typeof items.$inferSelect;

const FIELDS = [
  {
    factory: 'factoryRoadNameId',
    delivered: 'deliveredRoadNameId',
    current: 'currentRoadNameId',
    modField: 'current_road_name_id',
  },
  {
    factory: 'factoryRoadNumber',
    delivered: 'deliveredRoadNumber',
    current: 'currentRoadNumber',
    modField: 'current_road_number',
  },
  {
    factory: 'factoryReportingMark',
    delivered: 'deliveredReportingMark',
    current: 'currentReportingMark',
    modField: 'current_reporting_mark',
  },
] as const;

const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? null) === (b ?? null);

/**
 * The road name a modification's recorded "before" stands for now: a merge since then moved it
 * to another entry, as removeModification follows (Antigravity review T3).
 */
function lastOfMerges(db: Db, ctx: Context, value: unknown): string | null {
  if (typeof value !== 'string') return (value as string | null) ?? null;
  let ref = getReference(db, ctx.collectionId, 'road_name', value);
  for (let hops = 0; ref.mergedIntoId !== null && hops < 20; hops++) {
    ref = getReference(db, ctx.collectionId, 'road_name', ref.mergedIntoId);
  }
  return ref.id;
}

/**
 * Call inside the product's save transaction. Returns the ids of the items it changed: their
 * version went up, so an Edit page saving the item next must expect that.
 */
export function carryRoadCorrection(db: Db, ctx: Context, before: ProductRow, after: ProductRow): string[] {
  const fixed = FIELDS.filter((f) => !same(before[f.factory], after[f.factory]));
  if (fixed.length === 0) return [];
  const rows = db
    .select()
    .from(items)
    .where(and(eq(items.collectionId, ctx.collectionId), eq(items.productId, before.id)))
    .all();
  const changed: string[] = [];
  for (const item of rows) {
    // Oldest first: the first one to change a field recorded the copied value as "before".
    const mods = db
      .select()
      .from(modifications)
      .where(and(eq(modifications.itemId, item.id), isNull(modifications.deletedAt)))
      .all()
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    const set: Partial<ItemRow> = {};
    const changes: Record<string, [unknown, unknown]> = {};
    /** Modification id -> change field -> the corrected "before". */
    const modFixes = new Map<string, Map<string, string | null>>();
    for (const f of fixed) {
      const old = before[f.factory];
      const value = after[f.factory] ?? null;
      if (!same(item[f.delivered], old)) continue;
      set[f.delivered] = value;
      changes[f.delivered] = [item[f.delivered] ?? null, value];
      const first = mods.find((m) => m.changes.some((c) => c.field === f.modField));
      if (!first) {
        if (same(item[f.current], old)) {
          set[f.current] = value;
          changes[f.current] = [item[f.current] ?? null, value];
        }
      } else if (
        first.changes.some(
          (c) =>
            c.field === f.modField &&
            same(
              f.modField === 'current_road_name_id' ? lastOfMerges(db, ctx, c.before) : (c.before as string | null),
              old,
            ),
        )
      ) {
        const fixes = modFixes.get(first.id) ?? new Map<string, string | null>();
        fixes.set(f.modField, value);
        modFixes.set(first.id, fixes);
      }
    }
    if (Object.keys(changes).length === 0) continue;
    if ('deliveredRoadNumber' in set)
      set.deliveredRoadNumberNorm = normalizeRoadNumber(set.deliveredRoadNumber ?? null);
    if ('currentRoadNumber' in set) set.currentRoadNumberNorm = normalizeRoadNumber(set.currentRoadNumber ?? null);
    db.update(items)
      .set({ ...set, version: item.version + 1, updatedAt: Date.now() })
      .where(eq(items.id, item.id))
      .run();
    writeAudit(db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'items',
      targetId: item.id,
      // The marker tells the item's history this came from the catalog entry.
      changes: { ...changes, fromProduct: [null, before.id] },
    });
    for (const mod of mods) {
      const fixes = modFixes.get(mod.id);
      if (!fixes) continue;
      const next = mod.changes.map((c) => (fixes.has(c.field) ? { ...c, before: fixes.get(c.field) ?? null } : c));
      db.update(modifications)
        .set({ changes: next, version: mod.version + 1, updatedAt: Date.now() })
        .where(eq(modifications.id, mod.id))
        .run();
      writeAudit(db, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: 'modifications',
        targetId: mod.id,
        changes: { changes: [mod.changes, next], fromProduct: [null, before.id] },
      });
    }
    changed.push(item.id);
  }
  return changed;
}
