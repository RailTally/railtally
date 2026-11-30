// More than one collection (decided 2026-11-28): one per scale, or a personal collection
// next to a club's. Anyone signed in can create collections and owns the ones they create.
// A new collection starts with either the starter lists (the server applies the bundled
// seed, as for the first collection) or a copy of one of your collections' lists.
//
// Copying lists copies every list table row of the source collection, including entries
// that were deleted or merged away, with new ids and every link between them remapped
// (maker of a product line, parent location, sub-type parent, merge pointers, road name
// successions, scales tagged on entries), plus the collection's settings (my scales, my
// regions, default scale, the starter-list version...). Keeping deleted and merged entries
// and the starter-list version matters: otherwise the next starter-list update would put
// back entries you had removed.

import type { Db } from '@railtally/db';
import {
  collections,
  locations,
  manufacturers,
  memberships,
  newId,
  productLines,
  referenceValues,
  retailers,
  roadNameSuccessions,
  roadNames,
  scales,
  settings,
} from '@railtally/db/schema';
import { COLLECTION_KINDS, UNIT_SYSTEMS } from '@railtally/shared';
import { and, eq, sql } from 'drizzle-orm';
import { getTableConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import { z } from 'zod';
import { writeAudit } from './audit.ts';
import { id } from './common.ts';
import { CoreError } from './errors.ts';
import { msg } from './messages.ts';
import { currencyCode, parseInput, requiredText } from './validation.ts';

const CreateCollection = z.strictObject({
  name: requiredText(120),
  kind: z.enum(COLLECTION_KINDS).default('personal'),
  baseCurrency: currencyCode,
  units: z.enum(UNIT_SYSTEMS).default('imperial'),
  /** Copy the lists of this collection (you must be a member) instead of the starter lists. */
  copyListsFrom: id.nullable().optional(),
});

/** List tables in an order where every link points at a table already copied (or the same one). */
const LIST_TABLES: SQLiteTable[] = [
  scales,
  manufacturers,
  productLines,
  roadNames,
  retailers,
  locations,
  referenceValues,
];

/**
 * Creates a collection owned by `userId`. With `copyListsFrom` its lists are copied from that
 * collection; otherwise it's empty and the caller applies the starter lists (server seed).
 */
export function createCollection(
  db: Db,
  userId: string,
  input: unknown,
): { id: string; name: string; copiedLists: boolean } {
  const data = parseInput(CreateCollection, input);
  if (data.copyListsFrom) {
    const member = db
      .select({ id: memberships.id })
      .from(memberships)
      .where(and(eq(memberships.collectionId, data.copyListsFrom), eq(memberships.userId, userId)))
      .get();
    if (!member) throw new CoreError('not_found', msg('collections.suchCollectionCopyLists'));
  }
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const row = t
      .insert(collections)
      .values({
        name: data.name,
        kind: data.kind,
        baseCurrency: data.baseCurrency,
        units: data.units,
        createdBy: userId,
      })
      .returning()
      .get();
    t.insert(memberships).values({ collectionId: row.id, userId, role: 'owner' }).run();
    if (data.copyListsFrom) copyLists(t, data.copyListsFrom, row.id, userId);
    writeAudit(t, {
      collectionId: row.id,
      actor: { kind: 'user', userId },
      action: 'create',
      targetType: 'collections',
      targetId: row.id,
      changes: {
        name: [null, row.name],
        ...(data.copyListsFrom ? { listsCopiedFrom: [null, data.copyListsFrom] } : {}),
      },
    });
    return { id: row.id, name: row.name, copiedLists: !!data.copyListsFrom };
  });
}

const snake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** Copies every list row (and the settings) of `from` into `to`, remapping ids. */
export function copyLists(db: Db, from: string, to: string, userId: string): void {
  db.run(sql`PRAGMA defer_foreign_keys = ON`);
  const idMap = new Map<string, string>();
  const rowsByTable = LIST_TABLES.map((table) => {
    const rows = db.all<Record<string, unknown>>(
      sql`select * from ${sql.identifier(getTableConfig(table).name)} where collection_id = ${from}`,
    );
    for (const r of rows) idMap.set(r.id as string, newId());
    return { table, rows };
  });
  const remap = (v: unknown) => (typeof v === 'string' && idMap.has(v) ? idMap.get(v) : v);

  for (const { table, rows } of rowsByTable) {
    const config = getTableConfig(table);
    // Columns that point at another list row (maker, parent, merged into…).
    const linkColumns = new Set(
      config.foreignKeys
        .map((fk) => fk.reference())
        .filter((ref) => LIST_TABLES.includes(ref.foreignColumns[0]?.table as SQLiteTable))
        .map((ref) => snake(ref.columns[0]?.name ?? '')),
    );
    for (const r of rows) {
      const out: Record<string, unknown> = {
        ...r,
        id: idMap.get(r.id as string),
        collection_id: to,
        created_by: userId,
      };
      for (const c of linkColumns) out[c] = remap(r[c]);
      if (typeof r.scale_ids === 'string') {
        const list = JSON.parse(r.scale_ids) as string[];
        out.scale_ids = JSON.stringify(list.map((s) => idMap.get(s)).filter((s): s is string => !!s));
      }
      const cols = Object.keys(out);
      db.run(
        sql`insert into ${sql.identifier(config.name)} (${sql.join(
          cols.map((c) => sql.identifier(c)),
          sql`, `,
        )}) values (${sql.join(
          cols.map((c) => sql`${out[c] as never}`),
          sql`, `,
        )})`,
      );
    }
  }

  for (const s of db.select().from(roadNameSuccessions).where(eq(roadNameSuccessions.collectionId, from)).all()) {
    const predecessorId = idMap.get(s.predecessorId);
    const successorId = idMap.get(s.successorId);
    if (!predecessorId || !successorId) continue;
    db.insert(roadNameSuccessions)
      .values({ collectionId: to, predecessorId, successorId, year: s.year, kind: s.kind })
      .run();
  }

  // Settings (my scales, my regions, default scale, starter-list version…), ids remapped.
  for (const s of db.select().from(settings).where(eq(settings.collectionId, from)).all()) {
    const value = Array.isArray(s.value) ? s.value.map(remap) : remap(s.value);
    db.insert(settings).values({ collectionId: to, key: s.key, value }).run();
  }
}

export interface CollectionInfo {
  id: string;
  name: string;
  kind: (typeof COLLECTION_KINDS)[number];
}

/** Lists a person can copy from: every collection they're a member of. */
export function collectionsOf(db: Db, userId: string): CollectionInfo[] {
  return db
    .select({ id: collections.id, name: collections.name, kind: collections.kind })
    .from(memberships)
    .innerJoin(collections, eq(collections.id, memberships.collectionId))
    .where(eq(memberships.userId, userId))
    .all();
}
