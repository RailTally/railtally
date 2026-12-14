// Trash and history (roadmap 1.11).
//
//  - Deleting anything moves it to the trash (deleted_at set); nothing is hard-deleted.
//    listTrash shows items, products, orders and reference entries in one list, newest first;
//    restoreFromTrash brings one back through its own service (same checks as restore).
//  - Children of a trashed pack are listed under their pack, not on their own: they come
//    back with it.
//  - listAudit reads the change history, for one record or the whole collection.

import type { Db } from '@railtally/db';
import { auditLog, items, orders, products, series, seriesEntries } from '@railtally/db/schema';
import { and, desc, eq, isNotNull, isNull, lt, type SQL, sql } from 'drizzle-orm';
import type { Context } from './common.ts';
import { CoreError } from './errors.ts';
import { restoreItem } from './items/service.ts';
import { msg } from './messages.ts';
import { restoreOrder } from './orders/service.ts';
import { restoreProduct } from './products/service.ts';
import { isReferenceKind, REFERENCE_KINDS } from './reference/registry.ts';
import { listTrashedReference, restoreReference } from './reference/service.ts';
import { entryName, restoreSeriesEntry } from './series/service.ts';

export type TrashType = 'item' | 'product' | 'order' | 'series_entry' | (typeof REFERENCE_KINDS)[number];

export interface TrashEntry {
  type: TrashType;
  id: string;
  name: string | null;
  deletedAt: number;
  /** Packs: how many children come back with it. */
  childCount?: number;
}

export function listTrash(db: Db, collectionId: string): TrashEntry[] {
  const out: TrashEntry[] = [];
  const trashedItems = db
    .select({
      id: items.id,
      name: items.name,
      productName: products.name,
      deletedAt: items.deletedAt,
      partOfItemId: items.partOfItemId,
    })
    .from(items)
    .leftJoin(products, eq(products.id, items.productId))
    .where(and(eq(items.collectionId, collectionId), isNotNull(items.deletedAt)))
    .all();
  const byId = new Map(trashedItems.map((r) => [r.id, r]));
  const childCounts = new Map<string, number>();
  for (const r of trashedItems) {
    const pack = r.partOfItemId ? byId.get(r.partOfItemId) : undefined;
    if (pack && pack.deletedAt === r.deletedAt) childCounts.set(pack.id, (childCounts.get(pack.id) ?? 0) + 1);
  }
  for (const r of trashedItems) {
    const pack = r.partOfItemId ? byId.get(r.partOfItemId) : undefined;
    if (pack && pack.deletedAt === r.deletedAt) continue;
    out.push({
      type: 'item',
      id: r.id,
      name: r.name ?? r.productName,
      deletedAt: r.deletedAt as number,
      ...(childCounts.has(r.id) ? { childCount: childCounts.get(r.id) } : {}),
    });
  }

  for (const p of db
    .select({ id: products.id, name: products.name, deletedAt: products.deletedAt })
    .from(products)
    .where(and(eq(products.collectionId, collectionId), isNotNull(products.deletedAt)))
    .all()) {
    out.push({ type: 'product', id: p.id, name: p.name, deletedAt: p.deletedAt as number });
  }

  for (const o of db
    .select({ id: orders.id, number: orders.orderNumber, on: orders.orderedOn, deletedAt: orders.deletedAt })
    .from(orders)
    .where(and(eq(orders.collectionId, collectionId), isNotNull(orders.deletedAt)))
    .all()) {
    out.push({ type: 'order', id: o.id, name: o.number ?? o.on, deletedAt: o.deletedAt as number });
  }

  // A series place on its own ("#14 Ohio (State Cars)"); a trashed series is listed as the
  // series, and its places go with it.
  for (const e of db
    .select({
      id: seriesEntries.id,
      number: seriesEntries.number,
      label: seriesEntries.label,
      seriesName: series.name,
      deletedAt: seriesEntries.deletedAt,
    })
    .from(seriesEntries)
    .innerJoin(series, eq(series.id, seriesEntries.seriesId))
    .where(
      and(
        eq(seriesEntries.collectionId, collectionId),
        isNotNull(seriesEntries.deletedAt),
        isNull(series.deletedAt),
        isNull(series.mergedIntoId),
      ),
    )
    .all()) {
    out.push({
      type: 'series_entry',
      id: e.id,
      name: `${entryName(e)} (${e.seriesName})`,
      deletedAt: e.deletedAt as number,
    });
  }

  for (const kind of REFERENCE_KINDS) {
    for (const r of listTrashedReference(db, collectionId, kind)) {
      out.push({ type: kind, id: r.id, name: r.name, deletedAt: r.deletedAt as number });
    }
  }
  return out.sort((a, b) => b.deletedAt - a.deletedAt || a.id.localeCompare(b.id));
}

export function restoreFromTrash(db: Db, ctx: Context, type: string, id: string): unknown {
  if (type === 'item') return restoreItem(db, ctx, id);
  if (type === 'product') return restoreProduct(db, ctx, id);
  if (type === 'order') return restoreOrder(db, ctx, id);
  if (type === 'series_entry') return restoreSeriesEntry(db, ctx, id);
  if (isReferenceKind(type)) return restoreReference(db, ctx, type, id);
  throw new CoreError('validation_failed', msg('trash.unknownType', { type }), {
    fields: { type: ['unknown type'] },
  });
}

export type AuditRow = typeof auditLog.$inferSelect;

export interface AuditListOptions {
  targetType?: string;
  targetId?: string;
  /** Page backwards: entries strictly older than this time (epoch ms). */
  before?: number;
  /**
   * With `before`: the id of the last entry shown at that time, so entries sharing its millisecond
   * (a pack's cascade, a bulk purge) aren't skipped: the next page starts right after it.
   */
  beforeId?: string;
  limit?: number;
}

/** Change history, newest first. */
export function listAudit(db: Db, collectionId: string, opts: AuditListOptions = {}): AuditRow[] {
  const where: SQL[] = [eq(auditLog.collectionId, collectionId)];
  if (opts.targetType) where.push(eq(auditLog.targetType, opts.targetType));
  if (opts.targetId) where.push(eq(auditLog.targetId, opts.targetId));
  if (opts.before !== undefined) {
    const older = lt(auditLog.occurredAt, opts.before);
    // Same order as the list: time, then id, both newest first. A row-value comparison keeps
    // SQLite's seek on the time index (an OR of two conditions made deep pages rescan newer rows).
    where.push(
      opts.beforeId ? sql`(${auditLog.occurredAt}, ${auditLog.id}) < (${opts.before}, ${opts.beforeId})` : older,
    );
  }
  return db
    .select()
    .from(auditLog)
    .where(and(...where))
    .orderBy(desc(auditLog.occurredAt), desc(auditLog.id))
    .limit(Math.min(opts.limit ?? 100, 500))
    .all();
}
