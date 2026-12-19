// Reference lists (roadmap 1.3): create, edit, hide, aliases, soft delete, restore,
// usage counts and name lookup. Merging lives in merge.ts.
//
// Rules (docs/data-model.md §1.2):
//  - A name is unique among LIVE rows (not deleted, not merged) within its scope,
//    compared with normalizeName, so "Micro-Trains" and "MICRO TRAINS" collide.
//  - Editing a seeded row marks it user_modified, so seed updates never overwrite it.
//  - Deleting is soft; rows that point at a deleted entry keep pointing at it.

import type { Db } from '@railtally/db';
import type { referenceValues } from '@railtally/db/schema';
import { regionOf } from '@railtally/shared';
import { and, eq, isNotNull, isNull, ne, type SQL, sql } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import { z } from 'zod';
import { type Actor, diffFields, writeAudit } from '../audit.ts';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';
import { normalizeName } from '../normalize.ts';
import { trackOverridesOf } from '../products/product-facts.ts';
import { reindexCollection } from '../search.ts';
import { aliases as aliasesSchema, globalKey, parseInput, requiredText, text } from '../validation.ts';
import { referencingColumns, sqlTableName } from './foreign-keys.ts';
import { guessEntry } from './guess.ts';
import { copiesPointingAt } from './merge.ts';
import { type CommonTable, type KindDef, kindDef, type ReferenceKind } from './registry.ts';

export interface RefContext {
  collectionId: string;
  actor: Actor;
}

/** A reference row: the shared columns, typed, plus its kind-specific columns. */
export type RefRow = CommonTable['$inferSelect'] & Record<string, unknown>;

const COMMON_FIELDS = {
  name: requiredText(120),
  aliases: aliasesSchema,
  hidden: z.boolean(),
  notes: text(2000).nullable(),
  sortOrder: z.number().int().nullable(),
  scaleIds: z.array(z.string().min(1)).max(50).nullable(),
};

const createSchema = (def: KindDef) =>
  z.strictObject({ ...COMMON_FIELDS, ...def.fields.partial().shape }).partial({
    aliases: true,
    hidden: true,
    notes: true,
    sortOrder: true,
    scaleIds: true,
  });

const updateSchema = (def: KindDef) =>
  z
    .strictObject({ version: z.number().int().positive(), ...COMMON_FIELDS, ...def.fields.shape })
    .partial()
    .required({
      version: true,
    });

/** Columns of any reference table, by camelCase key. */
export function col(def: KindDef, key: string): SQLiteColumn {
  const column = (def.table as unknown as Record<string, SQLiteColumn | undefined>)[key];
  if (!column) throw new Error(`${def.kind} has no column ${key}`);
  return column;
}

const common = (def: KindDef) => def.table as unknown as CommonTable;

function kindFilter(def: KindDef, collectionId: string): SQL[] {
  const t = common(def);
  const where: SQL[] = [eq(t.collectionId, collectionId)];
  if (def.listKey) where.push(eq(col(def, 'listKey'), def.listKey));
  return where;
}

function liveFilter(def: KindDef, collectionId: string): SQL[] {
  const t = common(def);
  return [...kindFilter(def, collectionId), isNull(t.deletedAt), isNull(t.mergedIntoId)];
}

/** Value of the scope column for uniqueness (manufacturer or parent), if any. */
export function scopeValue(def: KindDef, row: Record<string, unknown>): string | null | undefined {
  if (def.uniqueScope === 'manufacturer') return row.manufacturerId as string | undefined;
  if (def.uniqueScope === 'parent') return (row.parentId as string | null | undefined) ?? null;
  return undefined;
}

function scopeFilter(def: KindDef, scope: string | null | undefined): SQL[] {
  if (def.uniqueScope === 'manufacturer') return [eq(col(def, 'manufacturerId'), scope ?? '')];
  if (def.uniqueScope === 'parent') {
    return [scope ? eq(col(def, 'parentId'), scope) : isNull(col(def, 'parentId'))];
  }
  return [];
}

// --- Reading ------------------------------------------------------------------------

export interface ListOptions {
  includeHidden?: boolean;
  /** Matches names and aliases (normalized substring). */
  query?: string;
  /** product_line: only this manufacturer's lines. location/list: only children of this parent. */
  manufacturerId?: string;
  /** Only entries tagged with one of these scales, or with no scale at all ("My scales"). */
  scales?: string[];
  /** Manufacturers: only those tagged with this category, or untagged. */
  category?: string;
  /**
   * Road names and prototype models: only those whose country is in one of these regions
   * ("My regions"), plus any with no country or a country outside every region. Other kinds
   * ignore it (makers sell everywhere).
   */
  regions?: string[];
}

/** Kinds the "My regions" filter applies to, and where each keeps its country. */
const REGIONAL: Partial<Record<ReferenceKind, (r: RefRow) => unknown>> = {
  road_name: (r) => r.country,
  prototype_model: (r) => (r.attributes as Record<string, unknown> | null)?.country,
};

export function listReference(db: Db, collectionId: string, kind: ReferenceKind, opts: ListOptions = {}): RefRow[] {
  const def = kindDef(kind);
  const t = common(def);
  const where = liveFilter(def, collectionId);
  if (!opts.includeHidden) where.push(eq(t.hidden, false));
  if (opts.manufacturerId && def.links.manufacturerId) where.push(eq(col(def, 'manufacturerId'), opts.manufacturerId));
  let rows = db
    .select()
    .from(t)
    .where(and(...where))
    .orderBy(sql`coalesce(${t.sortOrder}, 2147483647)`, t.nameNorm)
    .all() as RefRow[];
  const q = normalizeName(opts.query);
  if (q) rows = rows.filter((r) => r.nameNorm.includes(q) || r.aliases.some((a) => normalizeName(a)?.includes(q)));
  if (opts.category) {
    rows = rows.filter((r) => {
      const cats = (r as { categories?: string[] | null }).categories;
      return !cats || cats.length === 0 || cats.includes(opts.category as string);
    });
  }
  const regions = opts.regions ?? [];
  const countryOf = REGIONAL[kind];
  if (regions.length > 0 && countryOf) {
    rows = rows.filter((r) => {
      const region = regionOf(typeof countryOf(r) === 'string' ? (countryOf(r) as string) : null);
      return region === null || regions.includes(region);
    });
  }
  const scales = opts.scales ?? [];
  if (scales.length > 0) {
    rows = rows.filter((r) => !r.scaleIds || r.scaleIds.length === 0 || r.scaleIds.some((s) => scales.includes(s)));
  }
  return rows;
}

/** Entries of this kind in the trash (deleted, not merged away). */
export function listTrashedReference(db: Db, collectionId: string, kind: ReferenceKind): RefRow[] {
  const def = kindDef(kind);
  const t = common(def);
  return db
    .select()
    .from(t)
    .where(and(...kindFilter(def, collectionId), isNotNull(t.deletedAt), isNull(t.mergedIntoId)))
    .all() as RefRow[];
}

/** Any row of this kind in the collection, including hidden, deleted and merged ones. */
export function getReference(db: Db, collectionId: string, kind: ReferenceKind, id: string): RefRow {
  const def = kindDef(kind);
  const row = db
    .select()
    .from(common(def))
    .where(and(eq(common(def).id, id), ...kindFilter(def, collectionId)))
    .get() as RefRow | undefined;
  if (!row) throw new CoreError('not_found', msg('reference.noSuchEntry', { kind }), { kind, id });
  return row;
}

function getLive(db: Db, collectionId: string, kind: ReferenceKind, id: string): RefRow {
  const row = getReference(db, collectionId, kind, id);
  if (row.deletedAt !== null) throw new CoreError('not_found', msg('reference.entryInTrash', { kind }), { kind, id });
  if (row.mergedIntoId !== null) {
    throw new CoreError('not_found', msg('reference.entryMerged', { kind }), {
      kind,
      id,
      mergedIntoId: row.mergedIntoId,
    });
  }
  return row;
}

/**
 * Finds the live entry a piece of text refers to: by normalized name first, then by any
 * alias, then (road names) by reporting mark, and finally by the name of an entry that
 * was merged away (following the merge).
 * Used by the importer, the seed loader and smart dropdowns.
 */
export function resolveReference(
  db: Db,
  collectionId: string,
  kind: ReferenceKind,
  value: string | null | undefined,
  scope?: string | null,
): RefRow | null {
  const def = kindDef(kind);
  const norm = normalizeName(value);
  if (!norm) return null;
  const inScope = def.uniqueScope === 'collection' ? [] : scopeFilter(def, scope);
  const live = db
    .select()
    .from(common(def))
    .where(and(...liveFilter(def, collectionId), ...inScope))
    .all() as RefRow[];
  const byName = live.find((r) => r.nameNorm === norm);
  if (byName) return byName;
  const byAlias = live.find((r) => r.aliases.some((a) => normalizeName(a) === norm));
  if (byAlias) return byAlias;
  // Spreadsheets often name a road by its bare reporting mark ("ACFX").
  if (kind === 'road_name') {
    const byMark = live.find((r) => normalizeName(r.reportingMark as string | null) === norm);
    if (byMark) return byMark;
  }
  const merged = db
    .select()
    .from(common(def))
    .where(
      and(
        ...kindFilter(def, collectionId),
        eq(common(def).nameNorm, norm),
        isNotNull(common(def).mergedIntoId),
        isNull(common(def).deletedAt),
      ),
    )
    .get() as RefRow | undefined;
  return merged ? followMerges(db, collectionId, kind, merged) : null;
}

/**
 * Best guess for descriptive text that names an entry somewhere inside it ("50' Box Car" →
 * Boxcar). Only for the import, which shows guesses for the user to check; see guess.ts.
 */
export function guessReference(
  db: Db,
  collectionId: string,
  kind: ReferenceKind,
  value: string | null | undefined,
  scope?: string | null,
): RefRow | null {
  if (!value?.trim()) return null;
  const def = kindDef(kind);
  const inScope = def.uniqueScope === 'collection' ? [] : scopeFilter(def, scope);
  const live = db
    .select()
    .from(common(def))
    .where(and(...liveFilter(def, collectionId), ...inScope))
    .all() as RefRow[];
  return guessEntry(value, live);
}

/** Walks merged_into_id to the surviving live entry (guarding against loops). */
export function followMerges(db: Db, collectionId: string, kind: ReferenceKind, row: RefRow): RefRow | null {
  let current: RefRow = row;
  for (let hops = 0; hops < 20 && current.mergedIntoId; hops++) {
    current = getReference(db, collectionId, kind, current.mergedIntoId);
  }
  return current.mergedIntoId || current.deletedAt !== null ? null : current;
}

/** How many rows elsewhere point at this entry, per table. */
export function referenceUsage(
  db: Db,
  collectionId: string,
  kind: ReferenceKind,
  id: string,
): { total: number; byTable: Record<string, number> } {
  const def = kindDef(kind);
  getReference(db, collectionId, kind, id);
  const byTable: Record<string, number> = {};
  let total = 0;
  for (const ref of referencingColumns(def.table)) {
    if (ref.isMergePointer) continue;
    const row = db.get<{ n: number }>(
      sql`select count(*) as n from ${sql.identifier(ref.table)} where ${sql.identifier(ref.column)} = ${id}`,
    );
    const n = row?.n ?? 0;
    if (n > 0) {
      const key = `${ref.table}.${ref.column}`;
      byTable[key] = n;
      total += n;
    }
  }
  return { total, byTable };
}

// --- Writing ------------------------------------------------------------------------

/** Options only internal callers (seed loader, community import) may set. */
export interface InternalCreateOptions {
  origin?: 'seed' | 'user' | 'community';
  globalKey?: string | null;
}

export function ensureUniqueName(
  db: Db,
  def: KindDef,
  collectionId: string,
  nameNorm: string,
  scope: string | null | undefined,
  exceptId?: string,
): void {
  const t = common(def);
  const where = [...liveFilter(def, collectionId), ...scopeFilter(def, scope), eq(t.nameNorm, nameNorm)];
  if (exceptId) where.push(ne(t.id, exceptId));
  const clash = db
    .select({ id: t.id, name: t.name })
    .from(t)
    .where(and(...where))
    .get();
  if (clash) {
    throw new CoreError('name_taken', msg('reference.nameExists', { name: clash.name }), {
      existingId: clash.id,
      existingName: clash.name,
    });
  }
}

/** Checks that linked ids (manufacturerId, parentId) are live rows of the right kind here. */
function checkLinks(db: Db, def: KindDef, collectionId: string, values: Record<string, unknown>): void {
  for (const [field, linkKind] of Object.entries(def.links)) {
    const id = values[field];
    if (typeof id !== 'string') continue;
    try {
      getLive(db, collectionId, linkKind, id);
    } catch {
      throw new CoreError('validation_failed', msg('reference.linkNotInCollection', { field, kind: linkKind }), {
        fields: { [field]: [`unknown ${linkKind}`] },
      });
    }
  }
}

function checkScaleIds(db: Db, collectionId: string, scaleIds: unknown): void {
  if (!Array.isArray(scaleIds)) return;
  for (const id of scaleIds) {
    try {
      getLive(db, collectionId, 'scale', String(id));
    } catch {
      throw new CoreError('validation_failed', msg('reference.scaleidsContainsUnknownScale'), {
        fields: { scaleIds: [`unknown scale ${String(id)}`] },
      });
    }
  }
}

/** Refuses a parent that would put an entry inside itself. */
export function checkNoCycle(db: Db, def: KindDef, collectionId: string, id: string, parentId: unknown): void {
  let current = typeof parentId === 'string' ? parentId : null;
  for (let hops = 0; current && hops < 100; hops++) {
    if (current === id) {
      throw new CoreError('validation_failed', msg('reference.entryCannotPlacedInside'), {
        fields: { parentId: ['would create a loop'] },
      });
    }
    current = (getReference(db, collectionId, def.kind, current).parentId as string | null) ?? null;
  }
}

/** Lists where a child can't have children of its own (car sub-types, decided 2026-11-27). */
const ONE_LEVEL: readonly ReferenceKind[] = ['car_type'];

/** Car types: a sub-type sits under a top-level type, and a type with sub-types can't become one. */
export function checkOneLevel(db: Db, def: KindDef, collectionId: string, id: string | null, parentId: unknown): void {
  if (!ONE_LEVEL.includes(def.kind) || typeof parentId !== 'string') return;
  const parent = getReference(db, collectionId, def.kind, parentId);
  if (parent.parentId) {
    throw new CoreError('validation_failed', msg('reference.pickMainTypeSub'), {
      fields: { parentId: ['must be a main type'] },
    });
  }
  if (id) {
    const t = def.table as typeof referenceValues;
    const child = db
      .select({ id: t.id })
      .from(t)
      .where(and(eq(t.collectionId, collectionId), eq(t.parentId, id), isNull(t.deletedAt)))
      .get();
    if (child) {
      throw new CoreError('validation_failed', msg('reference.typeHasSubTypes'), {
        fields: { parentId: ['has sub-types'] },
      });
    }
  }
}

function withDefaults(def: KindDef, data: Record<string, unknown>): Record<string, unknown> {
  const out = { ...data };
  if (def.kind === 'road_name') {
    out.isFictional ??= out.kind === 'fictional';
    out.shareWithCommunity ??= !out.isFictional;
  }
  if (def.listKey) out.attributes ??= {};
  return out;
}

/**
 * Runs input through the same validation and cleaning as createReference, without
 * writing anything. The seed loader uses it so updates are held to the same rules
 * (and compare equal to what create would have stored).
 */
export function cleanReferenceInput(kind: ReferenceKind, input: unknown): Record<string, unknown> {
  const def = kindDef(kind);
  return withDefaults(def, parseInput(createSchema(def), input) as Record<string, unknown>);
}

export function createReference(
  db: Db,
  ctx: RefContext,
  kind: ReferenceKind,
  input: unknown,
  internal: InternalCreateOptions = {},
): RefRow {
  const def = kindDef(kind);
  const data = withDefaults(def, parseInput(createSchema(def), input) as Record<string, unknown>);
  const missing = def.requiredOnCreate.filter((f) => data[f] === undefined || data[f] === null);
  if (missing.length > 0) {
    throw new CoreError('validation_failed', msg('reference.someRequiredFieldsMissing'), {
      fields: Object.fromEntries(missing.map((f) => [f, ['required']])),
    });
  }
  if (internal.globalKey) parseInput(globalKey, internal.globalKey);
  const name = data.name as string;
  const nameNorm = normalizeName(name) as string;
  checkLinks(db, def, ctx.collectionId, data);
  checkOneLevel(db, def, ctx.collectionId, null, data.parentId);
  checkScaleIds(db, ctx.collectionId, data.scaleIds);
  ensureUniqueName(db, def, ctx.collectionId, nameNorm, scopeValue(def, data));

  return db.transaction((tx) => {
    const row = tx
      .insert(def.table)
      .values({
        ...data,
        aliases: (data.aliases as string[] | undefined) ?? [],
        ...(def.listKey ? { listKey: def.listKey } : {}),
        collectionId: ctx.collectionId,
        createdBy: ctx.actor.userId ?? null,
        nameNorm,
        origin: internal.origin ?? 'user',
        globalKey: internal.globalKey ?? null,
      } as never)
      .returning()
      .get() as RefRow;
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'create',
      targetType: sqlTableName(def.table),
      targetId: row.id,
      changes: { name: [null, row.name] },
    });
    return row;
  });
}

export function updateReference(db: Db, ctx: RefContext, kind: ReferenceKind, id: string, input: unknown): RefRow {
  const def = kindDef(kind);
  const { version, ...patch } = parseInput(updateSchema(def), input) as Record<string, unknown> & { version: number };
  const before = getLive(db, ctx.collectionId, kind, id);
  if (before.version !== version) {
    throw new CoreError('version_conflict', msg('reference.someoneElseChangedEntry'), {
      currentVersion: before.version,
    });
  }
  const merged = { ...before, ...patch };
  const nameNorm = normalizeName(merged.name as string) as string;
  checkLinks(db, def, ctx.collectionId, patch);
  checkScaleIds(db, ctx.collectionId, patch.scaleIds);
  if ('parentId' in patch && def.links.parentId) checkNoCycle(db, def, ctx.collectionId, id, patch.parentId);
  if ('parentId' in patch) checkOneLevel(db, def, ctx.collectionId, id, patch.parentId);
  if (def.kind === 'product_line' && 'manufacturerId' in patch && patch.manufacturerId !== before.manufacturerId) {
    throw new CoreError('validation_failed', msg('reference.productLineCannotMove'), {
      fields: { manufacturerId: ['cannot change'] },
    });
  }
  ensureUniqueName(db, def, ctx.collectionId, nameNorm, scopeValue(def, merged), id);

  // A copy of a catalog product names this entry's key, or its name while it has none, and a
  // road name's sharing decides what is sent: changing those keeps the copies' record of what
  // differs from the catalog in step, as a merge does (review C9).
  const copies = ENTRY_FACT_FIELDS.some((f) => f in patch) ? copiesPointingAt(db, ctx.collectionId, kind, id) : [];
  const result = trackOverridesOf(db, ctx, copies, (d) =>
    d.transaction((tx) => {
      const t = common(def);
      const after = tx
        .update(def.table)
        .set({
          ...patch,
          nameNorm,
          version: before.version + 1,
          userModified: before.origin !== 'user' ? true : before.userModified,
        } as never)
        .where(eq(t.id, id))
        .returning()
        .get() as RefRow;
      const changes = diffFields(before, after, Object.keys(patch));
      if (Object.keys(changes).length > 0) {
        writeAudit(tx as unknown as Db, {
          collectionId: ctx.collectionId,
          actor: ctx.actor,
          action: 'update',
          targetType: sqlTableName(def.table),
          targetId: id,
          changes,
        });
      }
      return { after, changes };
    }),
  );
  // Names, aliases, marks and the location tree appear in item search text.
  if (SEARCHED_FIELDS.some((f) => f in result.changes)) reindexCollection(db, ctx.collectionId);
  return result.after;
}

/**
 * Entry fields a product copied from the catalog takes its facts from (productFacts). A road's
 * mark decides whether a product's mark reads as the road's own (W41).
 */
const ENTRY_FACT_FIELDS = ['name', 'globalKey', 'shareWithCommunity', 'reportingMark'];

/** Reference fields that appear in item search text: changing one needs a reindex. */
export const SEARCHED_FIELDS = ['name', 'aliases', 'reportingMark', 'parentId'];

/** Moves an entry to the trash. Anything pointing at it keeps pointing at it. */
export function deleteReference(db: Db, ctx: RefContext, kind: ReferenceKind, id: string): void {
  const def = kindDef(kind);
  const before = getLive(db, ctx.collectionId, kind, id);
  db.transaction((tx) => {
    tx.update(def.table)
      .set({ deletedAt: Date.now(), version: before.version + 1 } as never)
      .where(eq(common(def).id, id))
      .run();
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'delete',
      targetType: sqlTableName(def.table),
      targetId: id,
    });
  });
}

/** Brings an entry back from the trash (if its name is still free). */
export function restoreReference(db: Db, ctx: RefContext, kind: ReferenceKind, id: string): RefRow {
  const def = kindDef(kind);
  const row = getReference(db, ctx.collectionId, kind, id);
  if (row.deletedAt === null) return row;
  ensureUniqueName(db, def, ctx.collectionId, row.nameNorm, scopeValue(def, row), id);
  return db.transaction((tx) => {
    const after = tx
      .update(def.table)
      .set({ deletedAt: null, version: row.version + 1 } as never)
      .where(eq(common(def).id, id))
      .returning()
      .get() as RefRow;
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'restore',
      targetType: sqlTableName(def.table),
      targetId: id,
    });
    return after;
  });
}
