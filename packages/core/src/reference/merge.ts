// Merging reference entries: "Microtrains" folded into "Micro-Trains Line".
//
// In one transaction:
//  1. collisions between children are merged first (both manufacturers have a "Master"
//     product line; both locations contain a "Box 1")
//  2. every column in the schema that points at the loser is repointed to the winner
//     (found from the Drizzle foreign keys, so new tables are covered automatically)
//  3. scale_ids JSON arrays are repointed when merging scales
//  4. the loser's name and aliases become aliases of the winner, so old spellings and
//     old imports still resolve
//  5. the loser is tombstoned with merged_into_id (and anything already merged into the
//     loser now points at the winner, keeping chains one hop long)

import type { Db } from '@railtally/db';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { writeAudit } from '../audit.ts';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';
import { normalizeName } from '../normalize.ts';
import { trackOverridesOf } from '../products/product-facts.ts';
import { reindexCollection } from '../search.ts';
import { assertSeriesMergeable } from '../series/service.ts';
import { assertTagsMergeable } from '../service-log/merge-guard.ts';
import { referencingColumns, sqlTableName, TABLES_WITH_SCALE_IDS } from './foreign-keys.ts';
import { type CommonTable, kindDef, type ReferenceKind } from './registry.ts';
import { col, getReference, listReference, type RefContext, type RefRow } from './service.ts';

/**
 * Pure link tables where, after a merge, the loser's row duplicating the winner's is
 * simply redundant and may be dropped. Everywhere else a leftover row aborts the merge.
 */
const DEDUPE_TABLES = new Set(['item_tags', 'road_name_successions']);

/** Tables whose rows become invalid if both ends of a link point at the same entry. */
const SELF_LINK_TABLES: Record<string, [string, string]> = {
  road_name_successions: ['predecessor_id', 'successor_id'],
  product_contents: ['parent_product_id', 'child_product_id'],
};

function assertLive(row: RefRow, label: string): void {
  if (row.deletedAt !== null || row.mergedIntoId !== null) {
    throw new CoreError('merge_invalid', msg('reference.entryGone', { label }));
  }
}

/** True if `id` is `ancestorId` or somewhere below it in the parent tree. */
function isWithin(db: Db, collectionId: string, kind: ReferenceKind, id: string, ancestorId: string): boolean {
  let current: string | null = id;
  for (let hops = 0; current && hops < 100; hops++) {
    if (current === ancestorId) return true;
    current = (getReference(db, collectionId, kind, current).parentId as string | null) ?? null;
  }
  return false;
}

export interface MergeOptions {
  /**
   * The seed retiring one of its own entries (seed/retired.ts): the surviving seed entry stays
   * "untouched by you", so later seed updates still reach it.
   */
  bySeed?: boolean;
}

export function mergeReference(
  db: Db,
  ctx: RefContext,
  kind: ReferenceKind,
  loserId: string,
  winnerId: string,
  opts: MergeOptions = {},
): RefRow {
  if (loserId === winnerId) throw new CoreError('merge_invalid', msg('reference.entryCannotMergedInto'));
  // Copies of catalog products pointing at the loser get their facts changed by the merge, so
  // their record of what differs from the catalog is kept in step (S3 leftover, 2026-12-12).
  const touched = copiesPointingAt(db, ctx.collectionId, kind, loserId);
  const result = trackOverridesOf(db, ctx, touched, (t) => mergeInTx(t, ctx, kind, loserId, winnerId, false, opts));
  reindexCollection(db, ctx.collectionId);
  return result;
}

/** Catalog copies in the collection whose own columns point at this entry. */
export function copiesPointingAt(db: Db, collectionId: string, kind: ReferenceKind, id: string): string[] {
  const def = kindDef(kind);
  const ids = new Set<string>();
  for (const ref of referencingColumns(def.table)) {
    if (ref.table !== 'products' || ref.isMergePointer) continue;
    const rows = db.all<{ id: string }>(
      sql`select id from products where collection_id = ${collectionId} and source = 'community' and ${sql.identifier(ref.column)} = ${id}`,
    );
    for (const r of rows) ids.add(r.id);
  }
  // Merging manufacturers also merges their product lines: the copies of the loser's lines.
  if (kind === 'manufacturer') {
    const rows = db.all<{ id: string }>(
      sql`select p.id from products p join product_lines l on l.id = p.product_line_id where p.collection_id = ${collectionId} and p.source = 'community' and l.manufacturer_id = ${id}`,
    );
    for (const r of rows) ids.add(r.id);
  }
  return [...ids];
}

/**
 * `asPartOfParentMerge`: set when merging the children of two manufacturers, whose product
 * lines necessarily belong to different manufacturers until the parent merge finishes.
 */
function mergeInTx(
  db: Db,
  ctx: RefContext,
  kind: ReferenceKind,
  loserId: string,
  winnerId: string,
  asPartOfParentMerge = false,
  opts: MergeOptions = {},
): RefRow {
  const def = kindDef(kind);
  const loser = getReference(db, ctx.collectionId, kind, loserId);
  const winner = getReference(db, ctx.collectionId, kind, winnerId);
  assertLive(loser, 'merged-away');
  assertLive(winner, 'surviving');
  if (kind === 'product_line' && !asPartOfParentMerge && loser.manufacturerId !== winner.manufacturerId) {
    throw new CoreError('merge_invalid', msg('reference.productLinesMergedWithin'));
  }
  if (def.links.parentId && isWithin(db, ctx.collectionId, kind, winnerId, loserId)) {
    throw new CoreError('merge_invalid', msg('reference.entryCannotMergedInto2'));
  }
  // One car must never fill two places of a series (data-model §4 `series`).
  if (kind === 'series') assertSeriesMergeable(db, loserId, winnerId);
  if (kind === 'tag') assertTagsMergeable(db, ctx.collectionId, loserId, winnerId);

  // 1. Children that would collide after repointing get merged first.
  if (kind === 'manufacturer') {
    const winnerLines = listReference(db, ctx.collectionId, 'product_line', {
      includeHidden: true,
      manufacturerId: winnerId,
    });
    for (const line of listReference(db, ctx.collectionId, 'product_line', {
      includeHidden: true,
      manufacturerId: loserId,
    })) {
      const twin = winnerLines.find((w) => w.nameNorm === line.nameNorm);
      if (twin) mergeInTx(db, ctx, 'product_line', line.id, twin.id, true);
    }
  }
  if (kind === 'location') {
    const children = (parentId: string) =>
      db
        .select()
        .from(def.table as unknown as CommonTable)
        .where(
          and(
            eq(col(def, 'parentId'), parentId),
            isNull((def.table as unknown as CommonTable).deletedAt),
            isNull((def.table as unknown as CommonTable).mergedIntoId),
          ),
        )
        .all() as RefRow[];
    const winnerChildren = children(winnerId);
    for (const child of children(loserId)) {
      const twin = winnerChildren.find((w) => w.nameNorm === child.nameNorm);
      if (twin) mergeInTx(db, ctx, 'location', child.id, twin.id);
    }
  }

  // 2. Repoint every reference to the loser.
  for (const ref of referencingColumns(def.table)) {
    const table = sql.identifier(ref.table);
    const column = sql.identifier(ref.column);
    if (ref.isMergePointer) {
      // Entries previously merged into the loser now point straight at the winner.
      db.run(sql`update ${table} set ${column} = ${winnerId} where ${column} = ${loserId}`);
      continue;
    }
    const pair = SELF_LINK_TABLES[ref.table];
    if (pair) {
      const [a, b] = pair.map((c) => sql.identifier(c));
      // A link between loser and winner would become winner->winner: drop it.
      db.run(
        sql`delete from ${table} where (${a} = ${loserId} and ${b} = ${winnerId}) or (${a} = ${winnerId} and ${b} = ${loserId})`,
      );
    }
    // OR IGNORE: if the winner already has the same link (same tag on an item, same
    // succession), keep the winner's row and drop the loser's duplicate below.
    db.run(sql`update or ignore ${table} set ${column} = ${winnerId} where ${column} = ${loserId}`);
    if (DEDUPE_TABLES.has(ref.table)) {
      db.run(sql`delete from ${table} where ${column} = ${loserId}`);
    } else {
      // OR IGNORE also skips rows that fail a CHECK, so anything left here is a row we
      // could not repoint. Never delete real data: abort the whole merge instead.
      const left = db.get<{ n: number }>(sql`select count(*) as n from ${table} where ${column} = ${loserId}`);
      if ((left?.n ?? 0) > 0) {
        throw new CoreError('merge_invalid', msg('reference.repointFailed', { count: left?.n, table: ref.table }), {
          table: ref.table,
          column: ref.column,
        });
      }
    }
  }

  // 3. scale_ids arrays (JSON, so no foreign key to follow).
  if (kind === 'scale') {
    for (const tableName of TABLES_WITH_SCALE_IDS) {
      const rows = db.all<{ id: string; scale_ids: string }>(
        sql`select id, scale_ids from ${sql.identifier(tableName)} where scale_ids like ${`%${loserId}%`}`,
      );
      for (const row of rows) {
        const ids = (JSON.parse(row.scale_ids) as string[]).map((s) => (s === loserId ? winnerId : s));
        db.run(
          sql`update ${sql.identifier(tableName)} set scale_ids = ${JSON.stringify([...new Set(ids)])} where id = ${row.id}`,
        );
      }
    }
  }

  // 4. Old spellings become aliases of the winner.
  const winnerNorm = winner.nameNorm;
  const aliases: string[] = [...winner.aliases];
  const seen = new Set(aliases.map((a) => normalizeName(a)));
  for (const candidate of [loser.name, ...loser.aliases]) {
    const norm = normalizeName(candidate);
    if (norm && norm !== winnerNorm && !seen.has(norm)) {
      seen.add(norm);
      aliases.push(candidate);
    }
  }
  const t = def.table as unknown as CommonTable;
  const after = db
    .update(def.table)
    .set({
      aliases,
      version: winner.version + 1,
      userModified: winner.origin !== 'user' && !opts.bySeed ? true : winner.userModified,
    } as never)
    .where(eq(t.id, winnerId))
    .returning()
    .get() as RefRow;

  // 5. Tombstone the loser.
  db.update(def.table)
    .set({ mergedIntoId: winnerId, version: loser.version + 1 } as never)
    .where(eq(t.id, loserId))
    .run();

  writeAudit(db, {
    collectionId: ctx.collectionId,
    actor: ctx.actor,
    action: 'merge',
    targetType: sqlTableName(def.table),
    targetId: loserId,
    changes: { mergedIntoId: [null, winnerId], name: [loser.name, winner.name] },
  });
  return after;
}
