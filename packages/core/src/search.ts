// Search (roadmap 1.12): two FTS5 tables, one row per live item in each.
//
//  - search_index (words): item and product names, maker, product line, road names and
//    reporting marks, paint scheme, notes, tags and the location path.
//  - search_codes (trigram, so "8521" finds "176-8521"): catalog numbers, product
//    identifiers, serial number, and the current, delivered and every earlier road
//    number from modifications. Stored both as typed and normalized.
//
// Items are reindexed by the services that change them. A rename or merge of a reference
// entry, or a product edit, reindexes the affected items. reindexCollection rebuilds
// everything (cheap at hobby-collection sizes; also run after imports).
//
// A query matches an item when EVERY word of it matches either the words (as a prefix)
// or the codes (as a substring). Items with code hits rank first.

import type { Db } from '@railtally/db';
import {
  items,
  itemTags,
  locations,
  manufacturers,
  modifications,
  orderLines,
  orders,
  payments,
  productIdentifiers,
  productLines,
  products,
  referenceValues,
  roadNames,
} from '@railtally/db/schema';
import type { ItemStatus } from '@railtally/shared';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { normalizeCode } from './normalize.ts';

const MAX_TERMS = 8;

function nameOf(db: Db, table: typeof manufacturers | typeof productLines | typeof referenceValues, id: string | null) {
  if (!id) return null;
  return db.select({ name: table.name }).from(table).where(eq(table.id, id)).get()?.name ?? null;
}

function locationPath(db: Db, id: string | null): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let current = id;
  while (current && !seen.has(current) && out.length < 20) {
    seen.add(current);
    const row = db
      .select({ name: locations.name, parentId: locations.parentId })
      .from(locations)
      .where(eq(locations.id, current))
      .get();
    if (!row) break;
    out.unshift(row.name);
    current = row.parentId;
  }
  return out;
}

/** The text that goes into both FTS tables for one item, or null if it shouldn't be indexed. */
export function buildSearchDocument(db: Db, itemId: string): { body: string; codes: string } | null {
  const item = db.select().from(items).where(eq(items.id, itemId)).get();
  if (!item || item.deletedAt !== null) return null;
  const product = item.productId ? db.select().from(products).where(eq(products.id, item.productId)).get() : null;

  const words: (string | null | undefined)[] = [item.name, item.notes, item.conditionNote];
  const codes: (string | null | undefined)[] = [item.serialNumber];

  if (product) {
    words.push(product.name, product.description, nameOf(db, manufacturers, product.manufacturerId));
    words.push(nameOf(db, productLines, product.productLineId));
    codes.push(product.catalogNumberRaw, product.catalogNumberNorm);
    for (const ident of db
      .select({ value: productIdentifiers.value, valueNorm: productIdentifiers.valueNorm })
      .from(productIdentifiers)
      .where(eq(productIdentifiers.productId, product.id))
      .all()) {
      codes.push(ident.value, ident.valueNorm);
    }
  }

  for (const roadId of new Set([item.currentRoadNameId, item.deliveredRoadNameId])) {
    if (!roadId) continue;
    const road = db
      .select({ name: roadNames.name, mark: roadNames.reportingMark, aliases: roadNames.aliases })
      .from(roadNames)
      .where(eq(roadNames.id, roadId))
      .get();
    if (road) words.push(road.name, road.mark, ...road.aliases);
  }
  words.push(nameOf(db, referenceValues, item.currentPaintSchemeId));
  for (const tag of db
    .select({ name: referenceValues.name })
    .from(itemTags)
    .innerJoin(referenceValues, eq(referenceValues.id, itemTags.tagId))
    .where(eq(itemTags.itemId, itemId))
    .all()) {
    words.push(tag.name);
  }
  words.push(...locationPath(db, item.locationId));

  codes.push(item.currentRoadNumber, item.deliveredRoadNumber, item.currentReportingMark, item.deliveredReportingMark);
  for (const mod of db
    .select({ changes: modifications.changes })
    .from(modifications)
    .where(and(eq(modifications.itemId, itemId), isNull(modifications.deletedAt)))
    .all()) {
    for (const c of mod.changes) {
      if (c.field === 'current_road_number') codes.push(c.before as string | null, c.after as string | null);
    }
  }
  // Order numbers: the purchase order the item (or its pack) is on, and the shop's own numbers
  // on that order's payments (a separate deposit order, decided 2026-11-27).
  const onOrders = db
    .select({ id: orders.id, number: orders.orderNumber })
    .from(orderLines)
    .innerJoin(orders, eq(orders.id, orderLines.orderId))
    .where(
      and(
        inArray(orderLines.itemId, [itemId, item.partOfItemId ?? itemId]),
        eq(orders.direction, 'purchase'),
        isNull(orders.deletedAt),
      ),
    )
    .all();
  for (const o of onOrders) {
    codes.push(o.number);
    for (const p of db.select({ ref: payments.reference }).from(payments).where(eq(payments.orderId, o.id)).all()) {
      codes.push(p.ref);
    }
  }
  const withNorms = codes.flatMap((c) => (c ? [c, normalizeCode(c) ?? ''] : []));

  const join = (xs: (string | null | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))].join(' ');
  return { body: join(words), codes: join(withNorms) };
}

/** Rewrites the search rows for these items (removes them for trashed or missing items). */
/**
 * Remembers search rows that failed to update, in the database: later searches rebuild them.
 * Failing again moves an item to the back of the queue, so the rest get their turn.
 */
function markPending(db: Db, collectionId: string, itemId: string): void {
  db.run(
    sql`insert into search_pending (collection_id, item_id, created_at) values (${collectionId}, ${itemId}, ${Date.now()})
        on conflict do update set created_at = excluded.created_at`,
  );
}

/** Rewrites one item's search rows all at once (a failure leaves the old rows). */
function reindexOne(db: Db, itemId: string): void {
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    t.run(sql`delete from search_index where item_id = ${itemId}`);
    t.run(sql`delete from search_codes where item_id = ${itemId}`);
    const doc = buildSearchDocument(t, itemId);
    if (doc) {
      const collectionId = t.select({ c: items.collectionId }).from(items).where(eq(items.id, itemId)).get()?.c;
      t.run(
        sql`insert into search_index (item_id, collection_id, body) values (${itemId}, ${collectionId}, ${doc.body})`,
      );
      t.run(
        sql`insert into search_codes (item_id, collection_id, codes) values (${itemId}, ${collectionId}, ${doc.codes})`,
      );
    }
    t.run(sql`delete from search_pending where item_id = ${itemId}`);
  });
}

/**
 * Rewrites these items' search rows. Each item's rows are swapped all at once, so a failure
 * leaves its old rows (still findable by what it said before) instead of none. A failed item is
 * written to `search_pending` and rebuilt at the next search, even after a restart, and the
 * write that called this still succeeds: it's saved, and reporting it as failed would invite a
 * repeat that creates a second item (Codex adversarial reviews 2026-12-09, batch 7). Only when
 * even that can't be recorded is the error thrown.
 */
export function reindexItems(db: Db, itemIds: string[]): void {
  for (const itemId of new Set(itemIds)) {
    try {
      reindexOne(db, itemId);
    } catch (e) {
      const collectionId = db.select({ c: items.collectionId }).from(items).where(eq(items.id, itemId)).get()?.c;
      if (!collectionId) throw e;
      markPending(db, collectionId, itemId);
    }
  }
}

export function reindexItem(db: Db, itemId: string): void {
  reindexItems(db, [itemId]);
}

/** Rebuilds the search rows for every item in the collection (a failure keeps the old rows and is retried). */
export function reindexCollection(db: Db, collectionId: string): void {
  try {
    db.transaction((tx) => {
      const t = tx as unknown as Db;
      t.run(sql`delete from search_index where collection_id = ${collectionId}`);
      t.run(sql`delete from search_codes where collection_id = ${collectionId}`);
      const ids = t
        .select({ id: items.id })
        .from(items)
        .where(and(eq(items.collectionId, collectionId), isNull(items.deletedAt)))
        .all()
        .map((r) => r.id);
      for (const id of ids) reindexOne(t, id);
      t.run(sql`delete from search_pending where collection_id = ${collectionId}`);
    });
  } catch {
    // The old rows stay. Each item is queued on its own, so one that keeps failing doesn't hold
    // back the rest (Codex review of a5b7da3).
    db.transaction((tx) => {
      const t = tx as unknown as Db;
      for (const r of t
        .select({ id: items.id })
        .from(items)
        .where(and(eq(items.collectionId, collectionId), isNull(items.deletedAt)))
        .all())
        markPending(t, collectionId, r.id);
    });
  }
}

/** Rebuilds up to 100 of what failed to update earlier, oldest first; a repeat failure goes to the back. */
function retryPending(db: Db, collectionId: string): void {
  const rows = db.all<{ item_id: string }>(
    sql`select item_id from search_pending where collection_id = ${collectionId} order by created_at, item_id limit 100`,
  );
  if (rows.length > 0)
    reindexItems(
      db,
      rows.map((r) => r.item_id),
    );
}

/** Reindexes the items that use this product. */
export function reindexProductItems(db: Db, productId: string): void {
  reindexItems(
    db,
    db
      .select({ id: items.id })
      .from(items)
      .where(eq(items.productId, productId))
      .all()
      .map((r) => r.id),
  );
}

// --- Querying -----------------------------------------------------------------------

/** Splits a query into terms. Quotes are dropped so they can't break the FTS syntax; terms with no letters or digits (a stray "-") are ignored. */
function terms(query: string): string[] {
  return query
    .replace(/"/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => /[\p{L}\p{N}]/u.test(t))
    .slice(0, MAX_TERMS);
}

function idsFor(db: Db, query: ReturnType<typeof sql>): Set<string> {
  return new Set(db.all<{ item_id: string }>(query).map((r) => r.item_id));
}

export interface SearchOptions {
  status?: ItemStatus[];
  /** At most 500 (default 100); null = every match, for callers that filter further. */
  limit?: number | null;
}

export interface SearchHit {
  itemId: string;
  /** How many query terms matched a code (catalog/road/serial number); used for ranking. */
  codeHits: number;
}

/** Item ids matching every term, best first. */
export function searchItems(db: Db, collectionId: string, query: string, opts: SearchOptions = {}): SearchHit[] {
  retryPending(db, collectionId);
  const list = terms(query);
  if (list.length === 0) return [];
  let matched = null as Set<string> | null;
  const codeHits = new Map<string, number>();

  for (const term of list) {
    const wordExpr = `"${term}"*`;
    const words = idsFor(
      db,
      sql`select item_id from search_index where collection_id = ${collectionId} and search_index match ${wordExpr}`,
    );
    const norm = normalizeCode(term);
    let codes = new Set<string>();
    if (norm) {
      codes =
        norm.length >= 3
          ? idsFor(
              db,
              sql`select item_id from search_codes where collection_id = ${collectionId} and search_codes match ${`"${norm}"`}`,
            )
          : idsFor(
              db,
              sql`select item_id from search_codes where collection_id = ${collectionId} and codes like ${`%${norm}%`}`,
            );
    }
    for (const id of codes) codeHits.set(id, (codeHits.get(id) ?? 0) + 1);
    const either = new Set([...words, ...codes]);
    matched = matched === null ? either : new Set([...matched].filter((id) => either.has(id)));
    if (matched.size === 0) return [];
  }

  let ids = [...(matched ?? [])];
  const created = new Map<string, number>();
  // In chunks: a broad search can match more items than one query may name.
  for (let i = 0; i < ids.length; i += 500) {
    const where = [
      eq(items.collectionId, collectionId),
      isNull(items.deletedAt),
      inArray(items.id, ids.slice(i, i + 500)),
    ];
    if (opts.status && opts.status.length > 0) where.push(inArray(items.status, opts.status));
    for (const r of db
      .select({ id: items.id, createdAt: items.createdAt })
      .from(items)
      .where(and(...where))
      .all())
      created.set(r.id, r.createdAt);
  }
  ids = ids.filter((id) => created.has(id));
  ids.sort(
    (a, b) =>
      (codeHits.get(b) ?? 0) - (codeHits.get(a) ?? 0) ||
      (created.get(b) ?? 0) - (created.get(a) ?? 0) ||
      a.localeCompare(b),
  );
  return (opts.limit === null ? ids : ids.slice(0, Math.min(opts.limit ?? 100, 500))).map((itemId) => ({
    itemId,
    codeHits: codeHits.get(itemId) ?? 0,
  }));
}
