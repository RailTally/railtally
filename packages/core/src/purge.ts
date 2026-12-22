// Permanent delete from the trash (parking lot, maintainer picks 2026-11-27): "Empty trash"
// and "Delete forever" on one entry. Owners only, browser login only (the routes enforce
// that). Nothing is ever deleted automatically.
//
// How a record is removed, decided per foreign key (`RULES`), so a table added later is
// never silently skipped (an unlisted foreign key counts as "block"):
//
//  - cascade: rows that belong to the record go with it (an item's details, events, tags,
//    photos links, valuations, modifications; an order's lines and payments; a product's
//    barcodes and set contents).
//  - null:    a loose link is cleared (an item mounted on the deleted item).
//  - block:   something still in use points at it (a live item uses a trashed product, a
//    live order lists a trashed item). "Delete forever" refuses with the reason;
//    "Empty trash" leaves that entry in the trash and reports why.
//
// Files: once their links are gone, attachments nothing uses any more are deleted, and the
// server removes their bytes from disk (only when no other collection has the same file).
// The audit log keeps its entries; a purge adds one per entry.

import type { Db } from '@railtally/db';
import * as schema from '@railtally/db/schema';
import { attachments, catalogPhotoSends, items, trackMovements } from '@railtally/db/schema';
import { and, eq, inArray, is, isNotNull, sql } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { writeAudit } from './audit.ts';
import type { Context } from './common.ts';
import { CoreError } from './errors.ts';
import { messageMap, msg, messageText as T } from './messages.ts';
import { kindDef } from './reference/registry.ts';
import { listTrash, type TrashEntry, type TrashType } from './trash.ts';

type Rule = 'cascade' | 'null' | 'block';

/** `referencing_table.column` → what to do when the row it points at is purged. */
const RULES: Record<string, Rule> = {
  // items
  'attachment_links.item_id': 'cascade',
  'eta_suggestions.item_id': 'cascade',
  'item_electronics.item_id': 'cascade',
  'item_equipment.item_id': 'cascade',
  'item_locomotive.item_id': 'cascade',
  'item_structure.item_id': 'cascade',
  'item_events.item_id': 'cascade',
  'item_tags.item_id': 'cascade',
  'items.mounted_on_item_id': 'null',
  'items.part_of_item_id': 'null',
  'modifications.item_id': 'cascade',
  'order_lines.item_id': 'block',
  'service_job_skips.item_id': 'cascade',
  'service_records.item_id': 'cascade',
  'set_track_lines.pack_item_id': 'cascade',
  'track_movements.item_id': 'cascade',
  'valuations.item_id': 'cascade',
  // what items own
  'attachment_links.modification_id': 'cascade',
  'attachment_links.valuation_id': 'cascade',
  // orders
  'attachment_links.order_id': 'cascade',
  'order_lines.order_id': 'cascade',
  'payments.order_id': 'cascade',
  'payments.receipt_link_id': 'null',
  'modifications.source_order_line_id': 'null',
  'track_movements.order_line_id': 'null',
  // products
  'attachment_links.product_id': 'cascade',
  'catalog_dismissed_corrections.product_id': 'cascade',
  'catalog_photo_sends.product_id': 'cascade',
  // a photo sent to the catalog goes with its file (removeUnusedFiles and forgetMissingFile delete these rows first)
  'catalog_photo_sends.attachment_id': 'cascade',
  'product_contents.parent_product_id': 'cascade',
  'product_identifiers.product_id': 'cascade',
  'series_entry_products.product_id': 'cascade',
  // a series takes its entries (and, by the database's own cascade, their links)
  'series_entries.series_id': 'cascade',
  // list entries: a merged-away entry only redirects to its winner; succession links are its own
  'scales.merged_into_id': 'cascade',
  'manufacturers.merged_into_id': 'cascade',
  'product_lines.merged_into_id': 'cascade',
  'road_names.merged_into_id': 'cascade',
  'retailers.merged_into_id': 'cascade',
  'locations.merged_into_id': 'cascade',
  'reference_values.merged_into_id': 'cascade',
  'series.merged_into_id': 'cascade',
  'road_name_successions.predecessor_id': 'cascade',
  'road_name_successions.successor_id': 'cascade',
};

const READABLE = messageMap('purge.used', [
  'items',
  'order_lines',
  'products',
  'product_contents',
  'set_track_lines',
  'item_tags',
  'item_equipment',
  'item_locomotive',
  'item_electronics',
  'orders',
  'product_lines',
  'reference_values',
  'locations',
  'service_jobs',
  'product_identifiers',
  'track_movements',
]) as Record<string, string>;

const TABLES = (Object.values(schema) as unknown[]).filter((v): v is SQLiteTable => is(v, SQLiteTable));
const toSnake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

interface Ref {
  table: string;
  column: string;
  /** Column that identifies the referencing row: `id`, or `item_id` for item detail tables. */
  owner: string;
  /** The owner column points at this table (`items` for detail tables, else the table itself). */
  ownerTable: string;
}

const refCache = new Map<string, Ref[]>();
function refsTo(table: string): Ref[] {
  const hit = refCache.get(table);
  if (hit) return hit;
  const out: Ref[] = [];
  for (const t of TABLES) {
    const config = getTableConfig(t);
    const hasId = config.columns.some((c) => c.name === 'id');
    for (const fk of config.foreignKeys) {
      const ref = fk.reference();
      const local = ref.columns[0];
      const foreign = ref.foreignColumns[0];
      if (!local || !foreign || ref.columns.length !== 1) continue;
      if (getTableConfig(foreign.table).name !== table) continue;
      out.push({
        table: config.name,
        column: toSnake(local.name),
        owner: hasId ? 'id' : 'item_id',
        ownerTable: hasId ? config.name : 'items',
      });
    }
  }
  refCache.set(table, out);
  return out;
}

const ruleOf = (r: Ref): Rule => RULES[`${r.table}.${r.column}`] ?? 'block';

function tableOf(type: TrashType): string {
  if (type === 'item') return 'items';
  if (type === 'product') return 'products';
  if (type === 'order') return 'orders';
  if (type === 'series_entry') return 'series_entries';
  return getTableConfig(kindDef(type).table).name;
}

const ident = (name: string) => sql.raw(`"${name.replace(/"/g, '')}"`);
const inList = (ids: string[]) =>
  sql.join(
    ids.map((i) => sql`${i}`),
    sql`, `,
  );

function select(db: Db, table: string, column: string, owner: string, ids: string[]): { owner: string }[] {
  const out: { owner: string }[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    out.push(
      ...db.all<{ owner: string }>(
        sql`select ${ident(owner)} as owner from ${ident(table)} where ${ident(column)} in (${inList(ids.slice(i, i + 500))})`,
      ),
    );
  }
  return out;
}

/** Everything that goes when these records go, by table. Children of id-less tables are deleted by item. */
function expand(db: Db, start: Map<string, Set<string>>): Map<string, Set<string>> {
  const set = new Map<string, Set<string>>();
  const add = (table: string, id: string) => {
    let s = set.get(table);
    if (!s) {
      s = new Set();
      set.set(table, s);
    }
    if (s.has(id)) return false;
    s.add(id);
    return true;
  };
  const queue: [string, string[]][] = [];
  for (const [table, ids] of start) {
    const fresh = [...ids].filter((id) => add(table, id));
    if (fresh.length) queue.push([table, fresh]);
  }
  while (queue.length) {
    const [table, ids] = queue.shift() as [string, string[]];
    for (const r of refsTo(table)) {
      if (ruleOf(r) !== 'cascade' || r.owner !== 'id') continue; // id-less children go with their item
      const fresh = select(db, r.table, r.column, 'id', ids)
        .map((x) => x.owner)
        .filter((id) => add(r.table, id));
      if (fresh.length) queue.push([r.table, fresh]);
    }
  }
  return set;
}

/** Lists of at most 500, under SQLite's limit on bound values. */
function chunks<T>(list: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += 500) out.push(list.slice(i, i + 500));
  return out;
}

/** Why these records can't go: references from rows that are not being deleted. */
function blockers(db: Db, set: Map<string, Set<string>>, table: string, ids: string[]): string[] {
  const reasons = new Set<string>();
  for (const r of refsTo(table)) {
    if (ruleOf(r) !== 'block') continue;
    const inSet = set.get(r.ownerTable) ?? new Set<string>();
    if (select(db, r.table, r.column, r.owner, ids).some((x) => !inSet.has(x.owner))) {
      reasons.add(READABLE[r.table] ?? r.table.replace(/_/g, ' '));
    }
  }
  if (table === 'items') {
    // An opened variety pack's cost is split over every lot its pieces went to, by their counts
    // (§13 2026-12-11, T5). Deleting one of those lots forever would move its share onto the
    // others and change sale gains already shown, so it waits until they all go together.
    const going = set.get('items') ?? new Set<string>();
    const groups = new Set<string>();
    for (const part of chunks(ids)) {
      for (const g of db
        .select({ groupId: trackMovements.groupId })
        .from(trackMovements)
        .where(
          and(
            inArray(trackMovements.itemId, part),
            eq(trackMovements.reason, 'open_pack'),
            isNotNull(trackMovements.groupId),
          ),
        )
        .all())
        groups.add(g.groupId as string);
    }
    const shared = chunks([...groups]).some((part) =>
      db
        .select({ itemId: trackMovements.itemId })
        .from(trackMovements)
        .where(inArray(trackMovements.groupId, part))
        .all()
        .some((m) => !going.has(m.itemId)),
    );
    if (shared) reasons.add(READABLE.track_movements as string);
  }
  return [...reasons];
}

export interface PurgeResult {
  /** Entries permanently deleted. */
  deleted: number;
  /** Entries left in the trash, and why. */
  kept: { type: TrashType; id: string; name: string | null; reason: string }[];
  /** sha256 of files no longer used anywhere: the server deletes their bytes. */
  filesToRemove: string[];
}

/** The start set for one trash entry: a trashed pack takes its trashed children with it. */
function startOf(db: Db, collectionId: string, entry: TrashEntry): [string, string[]] {
  const table = tableOf(entry.type);
  if (entry.type !== 'item') return [table, [entry.id]];
  const children = db
    .select({ id: items.id })
    .from(items)
    .where(and(eq(items.collectionId, collectionId), eq(items.partOfItemId, entry.id), isNotNull(items.deletedAt)))
    .all()
    .map((r) => r.id);
  return [table, [entry.id, ...children]];
}

function purge(db: Db, ctx: Context, entries: TrashEntry[], strict: boolean): PurgeResult {
  const kept: PurgeResult['kept'] = [];
  let todo = entries;
  // Leaving one entry out can block another that relied on it going too; repeat until stable.
  for (;;) {
    const start = new Map<string, Set<string>>();
    for (const e of todo) {
      const [table, ids] = startOf(db, ctx.collectionId, e);
      const s = start.get(table) ?? new Set<string>();
      for (const id of ids) s.add(id);
      start.set(table, s);
    }
    const set = expand(db, start);
    const stillOk: TrashEntry[] = [];
    for (const e of todo) {
      const [table, ids] = startOf(db, ctx.collectionId, e);
      const why = blockers(db, set, table, ids);
      if (why.length === 0) {
        stillOk.push(e);
        continue;
      }
      const reason = T('purge.stillUsed', { what: why.join(', ') });
      if (strict) throw new CoreError('validation_failed', msg('purge.cantDelete', { reason }), { reasons: why });
      kept.push({ type: e.type, id: e.id, name: e.name, reason });
    }
    if (stillOk.length === todo.length) break;
    todo = stillOk;
  }
  if (todo.length === 0) {
    // Still clear out files that were already left unused (a photo removed from its last item).
    const filesToRemove = db.transaction((tx) => removeUnusedFiles(tx as unknown as Db, ctx.collectionId, []));
    return { deleted: 0, kept, filesToRemove };
  }

  const start = new Map<string, Set<string>>();
  for (const e of todo) {
    const [table, ids] = startOf(db, ctx.collectionId, e);
    const s = start.get(table) ?? new Set<string>();
    for (const id of ids) s.add(id);
    start.set(table, s);
  }

  const filesToRemove = db.transaction((tx) => {
    const t = tx as unknown as Db;
    t.run(sql`PRAGMA defer_foreign_keys = ON`);
    const set = expand(t, start);
    const touchedFiles = new Set<string>();
    const linkIds = [...(set.get('attachment_links') ?? [])];
    for (let i = 0; i < linkIds.length; i += 500) {
      for (const r of t.all<{ a: string }>(
        sql`select attachment_id as a from attachment_links where id in (${inList(linkIds.slice(i, i + 500))})`,
      ))
        touchedFiles.add(r.a);
    }

    // Clear loose links, and delete the id-less rows (item details, tags) of items that go.
    for (const [table, ids] of set) {
      const list = [...ids];
      for (const r of refsTo(table)) {
        const rule = ruleOf(r);
        if (rule !== 'null' && !(rule === 'cascade' && r.owner !== 'id')) continue;
        for (let i = 0; i < list.length; i += 500) {
          const chunk = inList(list.slice(i, i + 500));
          t.run(
            rule === 'null'
              ? sql`update ${ident(r.table)} set ${ident(r.column)} = null where ${ident(r.column)} in (${chunk})`
              : sql`delete from ${ident(r.table)} where ${ident(r.column)} in (${chunk})`,
          );
        }
      }
    }
    const itemIds = [...(set.get('items') ?? [])];
    for (const [table, ids] of set) {
      const list = [...ids];
      for (let i = 0; i < list.length; i += 500) {
        t.run(sql`delete from ${ident(table)} where id in (${inList(list.slice(i, i + 500))})`);
      }
    }
    for (let i = 0; i < itemIds.length; i += 500) {
      const chunk = inList(itemIds.slice(i, i + 500));
      t.run(sql`delete from search_index where item_id in (${chunk})`);
      t.run(sql`delete from search_codes where item_id in (${chunk})`);
    }
    // Rows that name what's gone by id without a foreign key (L2 review E2): import history
    // (undo would find nothing to remove; list entries count too) and JMRI links. Ids are
    // UUIDv7, unique across tables, so the id alone is enough.
    for (const ids of set.values()) {
      const list = [...ids];
      for (let i = 0; i < list.length; i += 500) {
        const chunk = inList(list.slice(i, i + 500));
        t.run(sql`delete from import_batch_rows where target_id in (${chunk})`);
        t.run(sql`delete from external_refs where collection_id = ${ctx.collectionId} and target_id in (${chunk})`);
      }
    }

    for (const e of todo) {
      writeAudit(t, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'delete',
        targetType: tableOf(e.type),
        targetId: e.id,
        changes: { permanently: [false, true], name: [e.name, null] },
      });
    }
    // Everything else that went with them (the items in a set) gets its own row too: every
    // permanent delete is in the audit log (L2 review E2).
    const audited = new Set(todo.map((e) => e.id));
    for (const id of itemIds) {
      if (audited.has(id)) continue;
      writeAudit(t, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'delete',
        targetType: 'items',
        targetId: id,
        changes: { permanently: [false, true], withSet: [null, true] },
      });
    }

    return removeUnusedFiles(t, ctx.collectionId, [...touchedFiles]);
  });
  return { deleted: todo.length, kept, filesToRemove };
}

/**
 * Deletes attachment rows nothing uses any more: the ones just unlinked plus any already in
 * the trash (a photo removed from its last item). Returns the sha256 of files whose bytes
 * no collection needs.
 */
function removeUnusedFiles(db: Db, collectionId: string, candidates: string[]): string[] {
  const trashed = db
    .select({ id: attachments.id })
    .from(attachments)
    .where(and(eq(attachments.collectionId, collectionId), isNotNull(attachments.deletedAt)))
    .all()
    .map((r) => r.id);
  const ids = [...new Set([...candidates, ...trashed])];
  const shas: string[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const unused = db.all<{ id: string; sha256: string }>(
      sql`select a.id, a.sha256 from attachments a
          where a.collection_id = ${collectionId} and a.id in (${inList(chunk)})
            and not exists (select 1 from attachment_links l where l.attachment_id = a.id)
            and not exists (select 1 from import_batches b where b.source_attachment_id = a.id)`,
    );
    if (unused.length === 0) continue;
    db.delete(catalogPhotoSends)
      .where(
        inArray(
          catalogPhotoSends.attachmentId,
          unused.map((u) => u.id),
        ),
      )
      .run();
    db.delete(attachments)
      .where(
        inArray(
          attachments.id,
          unused.map((u) => u.id),
        ),
      )
      .run();
    for (const u of unused) {
      const elsewhere = db
        .select({ id: attachments.id })
        .from(attachments)
        .where(eq(attachments.sha256, u.sha256))
        .get();
      if (!elsewhere) shas.push(u.sha256);
    }
  }
  return [...new Set(shas)];
}

/** "Delete forever" for one trash entry. Throws with the reason when something still uses it. */
export function purgeFromTrash(db: Db, ctx: Context, type: string, id: string): PurgeResult {
  const entry = listTrash(db, ctx.collectionId).find((e) => e.type === type && e.id === id);
  if (!entry) throw new CoreError('not_found', msg('purge.trash'), { type, id });
  return purge(db, ctx, [entry], true);
}

/** "Empty trash": everything that can go, goes; the rest stays, with a reason. */
export function emptyTrash(db: Db, ctx: Context): PurgeResult {
  return purge(db, ctx, listTrash(db, ctx.collectionId), false);
}
