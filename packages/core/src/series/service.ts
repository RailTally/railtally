// Series checklists (roadmap 6.3, data-model §4 `series`, decided with the maintainer 2026-12-14).
//
//  - A series is a list entry (reference kind `series`: name, maker, hide, merge, trash).
//  - Its entries are the places in the list: a number as printed ("14", "14A", "DC"), a label
//    ("Ohio"), a position for sorting, and a kind: `regular` (the main run) or `special` (a
//    members-only car such as the territory cars), with a note saying why.
//  - Catalog entries are linked to an entry (several per entry: reruns). A catalog entry is in
//    at most one entry of a series, so one car never fills two places; core says which entry
//    it's already in instead of failing at the database's unique index.
//  - What you own is never stored: seriesProgress works it out from items every time.

import type { Db } from '@railtally/db';
import { items, products, series, seriesEntries, seriesEntryProducts } from '@railtally/db/schema';
import { SERIES_ENTRY_KINDS } from '@railtally/shared';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { diffFields, writeAudit } from '../audit.ts';
import { type Context, checkVersion } from '../common.ts';
import { CoreError } from '../errors.ts';
import { msg, messageText as T } from '../messages.ts';
import { normalizeCode, normalizeName } from '../normalize.ts';
import { getReference } from '../reference/service.ts';
import { parseInput, requiredText, text } from '../validation.ts';

export type SeriesEntryRow = typeof seriesEntries.$inferSelect;
export type SeriesEntryKind = (typeof SERIES_ENTRY_KINDS)[number];

export interface SeriesEntryView extends SeriesEntryRow {
  /** Catalog entries linked to this entry, oldest link first. */
  productIds: string[];
}

const EntryInput = z.strictObject({
  number: text(20).nullable().optional(),
  label: requiredText(120),
  kind: z.enum(SERIES_ENTRY_KINDS).optional(),
  note: text(200).nullable().optional(),
  /** Sort order; by default from the number ("14" → 14), else after the last entry. */
  position: z.number().int().min(-1_000_000).max(1_000_000).optional(),
});
const EntryPatch = EntryInput.partial().extend({ version: z.number().int().positive() });
export type SeriesEntryInput = z.input<typeof EntryInput>;

const ENTRY_FIELDS = ['number', 'label', 'kind', 'note', 'position'];
/** Audit rows name the table, as everywhere else (older rows say `series_entry`). */
const AUDIT_TARGET = 'series_entries';

/** "#14" and "14" are the same place; "07" and "7" are not (leading zeros kept, like road numbers). */
export const normalizeSeriesNumber = (value: string | null | undefined): string | null => normalizeCode(value);

/**
 * The number as printed, without a leading "#" ("#14" → "14"): entryName adds it back. A number
 * with no letters or digits ("-", "---") is no number: it couldn't tell two places apart.
 */
export function cleanSeriesNumber(value: string | null | undefined): string | null {
  const n = (value ?? '').replace(/^(#\s*)+/, '').trim();
  return n === '' || normalizeSeriesNumber(n) === null ? null : n;
}

/**
 * What an unnumbered place's name is matched by: its normal form, or, for a name that has none
 * (all non-Latin letters), the trimmed lower-case text, so two different such names never match.
 */
export function seriesLabelKey(label: string): string {
  return normalizeName(label) ?? `=${label.trim().toLowerCase()}`;
}

/** "#14 Ohio", "Ohio" when unnumbered. */
export function entryName(e: Pick<SeriesEntryRow, 'number' | 'label'>): string {
  return e.number ? `#${e.number} ${e.label}` : e.label;
}

/** A write and its audit entry commit together, or neither does (Codex review 2026-12-14). */
const inTx = <T>(db: Db, fn: (t: Db) => T): T => db.transaction((tx) => fn(tx as unknown as Db));

function liveSeries(db: Db, collectionId: string, seriesId: string) {
  const row = getReference(db, collectionId, 'series', seriesId);
  if (row.deletedAt !== null || row.mergedIntoId !== null) throw new CoreError('not_found', msg('series.seriesGone'));
  return row;
}

export function getSeriesEntry(db: Db, collectionId: string, entryId: string): SeriesEntryRow {
  const row = db
    .select()
    .from(seriesEntries)
    .where(and(eq(seriesEntries.collectionId, collectionId), eq(seriesEntries.id, entryId)))
    .get();
  if (!row) throw new CoreError('not_found', msg('series.entryNotFound'));
  return row;
}

/** A live entry of the series already using this number, other than `exceptId`. */
function numberTaken(db: Db, seriesId: string, numberNorm: string | null, exceptId?: string): SeriesEntryRow | null {
  if (!numberNorm) return null;
  const row = db
    .select()
    .from(seriesEntries)
    .where(
      and(
        eq(seriesEntries.seriesId, seriesId),
        eq(seriesEntries.numberNorm, numberNorm),
        isNull(seriesEntries.deletedAt),
      ),
    )
    .all()
    .find((e) => e.id !== exceptId);
  return row ?? null;
}

function defaultPosition(db: Db, seriesId: string, number: string | null): number {
  const lead = number ? /^\d+/.exec(number.trim()) : null;
  if (lead) return Math.min(Number(lead[0]), 1_000_000);
  const last = db
    .select({ max: sql<number | null>`max(${seriesEntries.position})` })
    .from(seriesEntries)
    .where(and(eq(seriesEntries.seriesId, seriesId), isNull(seriesEntries.deletedAt)))
    .get();
  return Math.min((last?.max ?? 0) + 1, 1_000_000);
}

export function createSeriesEntry(db: Db, ctx: Context, seriesId: string, input: unknown): SeriesEntryRow {
  return inTx(db, (t) => createSeriesEntryTx(t, ctx, seriesId, input));
}

function createSeriesEntryTx(db: Db, ctx: Context, seriesId: string, input: unknown): SeriesEntryRow {
  const data = parseInput(EntryInput, input);
  liveSeries(db, ctx.collectionId, seriesId);
  const number = cleanSeriesNumber(data.number);
  const numberNorm = normalizeSeriesNumber(number);
  const clash = numberTaken(db, seriesId, numberNorm);
  if (clash) throw new CoreError('name_taken', msg('series.numberTaken', { entry: entryName(clash) }));
  const row = db
    .insert(seriesEntries)
    .values({
      collectionId: ctx.collectionId,
      createdBy: ctx.actor.userId ?? null,
      seriesId,
      number,
      numberNorm,
      label: data.label,
      kind: data.kind ?? 'regular',
      note: data.note ?? null,
      position: data.position ?? defaultPosition(db, seriesId, number),
    })
    .returning()
    .get();
  writeAudit(db, {
    collectionId: ctx.collectionId,
    actor: ctx.actor,
    action: 'create',
    targetType: AUDIT_TARGET,
    targetId: row.id,
    changes: diffFields({}, row, ENTRY_FIELDS),
  });
  return row;
}

export function updateSeriesEntry(db: Db, ctx: Context, entryId: string, input: unknown): SeriesEntryRow {
  return inTx(db, (t) => updateSeriesEntryTx(t, ctx, entryId, input));
}

function updateSeriesEntryTx(db: Db, ctx: Context, entryId: string, input: unknown): SeriesEntryRow {
  const patch = parseInput(EntryPatch, input);
  const before = getSeriesEntry(db, ctx.collectionId, entryId);
  if (before.deletedAt !== null) throw new CoreError('not_found', msg('series.entryNotFound'));
  liveSeries(db, ctx.collectionId, before.seriesId);
  checkVersion(before.version, patch.version);
  const values: Partial<SeriesEntryRow> = {};
  if (patch.label !== undefined) values.label = patch.label;
  if (patch.kind !== undefined) values.kind = patch.kind;
  if (patch.note !== undefined) values.note = patch.note ?? null;
  if (patch.position !== undefined) values.position = patch.position;
  if (patch.number !== undefined) {
    values.number = cleanSeriesNumber(patch.number);
    values.numberNorm = normalizeSeriesNumber(values.number);
    const clash = numberTaken(db, before.seriesId, values.numberNorm, entryId);
    if (clash) throw new CoreError('name_taken', msg('series.numberTaken', { entry: entryName(clash) }));
  }
  const changes = diffFields(before, { ...before, ...values }, ENTRY_FIELDS);
  // Nothing changed: no new version and no audit row (an import undo reads a version bump as an edit).
  if (Object.keys(changes).length === 0) return before;
  const after = db
    .update(seriesEntries)
    .set({ ...values, version: before.version + 1 })
    .where(eq(seriesEntries.id, entryId))
    .returning()
    .get();
  writeAudit(db, {
    collectionId: ctx.collectionId,
    actor: ctx.actor,
    action: 'update',
    targetType: AUDIT_TARGET,
    targetId: entryId,
    changes,
  });
  return after;
}

/**
 * Moves an entry to the trash. Its links stay, so restoring it brings them back. Refused while
 * its series is in the trash, unless `seriesGone: 'allow'` (an import undo tidying its own places).
 */
export function deleteSeriesEntry(db: Db, ctx: Context, entryId: string, opts: { seriesGone?: 'allow' } = {}): void {
  inTx(db, (t) => deleteSeriesEntryTx(t, ctx, entryId, opts));
}

function deleteSeriesEntryTx(db: Db, ctx: Context, entryId: string, opts: { seriesGone?: 'allow' }): void {
  const before = getSeriesEntry(db, ctx.collectionId, entryId);
  if (before.deletedAt !== null) return;
  if (opts.seriesGone !== 'allow') liveSeries(db, ctx.collectionId, before.seriesId);
  db.update(seriesEntries)
    .set({ deletedAt: Date.now(), version: before.version + 1 })
    .where(eq(seriesEntries.id, entryId))
    .run();
  writeAudit(db, {
    collectionId: ctx.collectionId,
    actor: ctx.actor,
    action: 'delete',
    targetType: AUDIT_TARGET,
    targetId: entryId,
  });
}

export function restoreSeriesEntry(db: Db, ctx: Context, entryId: string): SeriesEntryRow {
  return inTx(db, (t) => restoreSeriesEntryTx(t, ctx, entryId));
}

function restoreSeriesEntryTx(db: Db, ctx: Context, entryId: string): SeriesEntryRow {
  const before = getSeriesEntry(db, ctx.collectionId, entryId);
  if (before.deletedAt === null) return before;
  liveSeries(db, ctx.collectionId, before.seriesId);
  const clash = numberTaken(db, before.seriesId, before.numberNorm, entryId);
  if (clash) throw new CoreError('name_taken', msg('series.numberTaken', { entry: entryName(clash) }));
  const after = db
    .update(seriesEntries)
    .set({ deletedAt: null, version: before.version + 1 })
    .where(eq(seriesEntries.id, entryId))
    .returning()
    .get();
  writeAudit(db, {
    collectionId: ctx.collectionId,
    actor: ctx.actor,
    action: 'restore',
    targetType: AUDIT_TARGET,
    targetId: entryId,
  });
  return after;
}

function linksOf(db: Db, entryIds: string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (entryIds.length === 0) return out;
  for (let i = 0; i < entryIds.length; i += 500) {
    for (const l of db
      .select({ entryId: seriesEntryProducts.entryId, productId: seriesEntryProducts.productId })
      .from(seriesEntryProducts)
      .where(inArray(seriesEntryProducts.entryId, entryIds.slice(i, i + 500)))
      .orderBy(asc(seriesEntryProducts.createdAt), asc(seriesEntryProducts.id))
      .all()) {
      out.set(l.entryId, [...(out.get(l.entryId) ?? []), l.productId]);
    }
  }
  return out;
}

/**
 * A series' live entries in order (position, then number), each with its catalog entries;
 * with `includeTrashed`, the ones in the trash too.
 */
export function listSeriesEntries(
  db: Db,
  collectionId: string,
  seriesId: string,
  opts: { includeTrashed?: boolean } = {},
): SeriesEntryView[] {
  const rows = db
    .select()
    .from(seriesEntries)
    .where(
      and(
        eq(seriesEntries.collectionId, collectionId),
        eq(seriesEntries.seriesId, seriesId),
        opts.includeTrashed ? undefined : isNull(seriesEntries.deletedAt),
      ),
    )
    .orderBy(asc(seriesEntries.position), asc(seriesEntries.numberNorm), asc(seriesEntries.id))
    .all();
  const links = linksOf(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({ ...r, productIds: links.get(r.id) ?? [] }));
}

/**
 * Puts a catalog entry in a series entry. Already there: the existing link is returned. In
 * another entry of the same series (even one in the trash): refused, naming it.
 */
export function linkSeriesProduct(db: Db, ctx: Context, entryId: string, productId: string): { linkId: string } {
  return inTx(db, (t) => linkSeriesProductTx(t, ctx, entryId, productId));
}

function linkSeriesProductTx(db: Db, ctx: Context, entryId: string, productId: string): { linkId: string } {
  const entry = getSeriesEntry(db, ctx.collectionId, entryId);
  if (entry.deletedAt !== null) throw new CoreError('not_found', msg('series.entryNotFound'));
  liveSeries(db, ctx.collectionId, entry.seriesId);
  const product = db
    .select({ id: products.id, deletedAt: products.deletedAt })
    .from(products)
    .where(and(eq(products.collectionId, ctx.collectionId), eq(products.id, productId)))
    .get();
  if (!product || product.deletedAt !== null) throw new CoreError('not_found', msg('series.productNotFound'));
  const existing = db
    .select({ id: seriesEntryProducts.id, entryId: seriesEntryProducts.entryId })
    .from(seriesEntryProducts)
    .where(and(eq(seriesEntryProducts.seriesId, entry.seriesId), eq(seriesEntryProducts.productId, productId)))
    .get();
  if (existing?.entryId === entryId) return { linkId: existing.id };
  if (existing) {
    const other = getSeriesEntry(db, ctx.collectionId, existing.entryId);
    const key = other.deletedAt === null ? 'series.alreadyInEntry' : 'series.alreadyInTrashedEntry';
    throw new CoreError('validation_failed', msg(key, { entry: entryName(other) }), { entryId: other.id });
  }
  const link = db
    .insert(seriesEntryProducts)
    .values({ collectionId: ctx.collectionId, entryId, seriesId: entry.seriesId, productId })
    .returning()
    .get();
  writeAudit(db, {
    collectionId: ctx.collectionId,
    actor: ctx.actor,
    action: 'update',
    targetType: AUDIT_TARGET,
    targetId: entryId,
    changes: { linkedProductId: [null, productId] },
  });
  return { linkId: link.id };
}

export function unlinkSeriesProduct(db: Db, ctx: Context, entryId: string, productId: string): void {
  inTx(db, (t) => unlinkSeriesProductTx(t, ctx, entryId, productId));
}

function unlinkSeriesProductTx(db: Db, ctx: Context, entryId: string, productId: string): void {
  getSeriesEntry(db, ctx.collectionId, entryId);
  const removed = db
    .delete(seriesEntryProducts)
    .where(
      and(
        eq(seriesEntryProducts.collectionId, ctx.collectionId),
        eq(seriesEntryProducts.entryId, entryId),
        eq(seriesEntryProducts.productId, productId),
      ),
    )
    .returning({ id: seriesEntryProducts.id })
    .all();
  if (removed.length === 0) return;
  writeAudit(db, {
    collectionId: ctx.collectionId,
    actor: ctx.actor,
    action: 'update',
    targetType: AUDIT_TARGET,
    targetId: entryId,
    changes: { linkedProductId: [productId, null] },
  });
}

/** Which live series entries a catalog entry is in ("#14 of State Cars"), for the item page. */
export function seriesOfProduct(
  db: Db,
  collectionId: string,
  productId: string,
): { seriesId: string; seriesName: string; entryId: string; number: string | null; label: string }[] {
  return db
    .select({
      seriesId: series.id,
      seriesName: series.name,
      entryId: seriesEntries.id,
      number: seriesEntries.number,
      label: seriesEntries.label,
    })
    .from(seriesEntryProducts)
    .innerJoin(seriesEntries, eq(seriesEntries.id, seriesEntryProducts.entryId))
    .innerJoin(series, eq(series.id, seriesEntryProducts.seriesId))
    .where(
      and(
        eq(seriesEntryProducts.collectionId, collectionId),
        eq(seriesEntryProducts.productId, productId),
        isNull(seriesEntries.deletedAt),
        isNull(series.deletedAt),
        isNull(series.mergedIntoId),
      ),
    )
    .orderBy(asc(series.name))
    .all();
}

// --- Progress ---------------------------------------------------------------------------

export type EntryState = 'have' | 'on_order' | 'wanted' | 'missing';

export interface EntryProgress {
  entry: SeriesEntryView;
  state: EntryState;
  /** Owned items for this entry (first one counts, the rest are extras). */
  owned: number;
  extras: number;
  /** Each linked catalog entry (release) and how many of it are owned. */
  releases: { productId: string; owned: number }[];
}

export interface ProgressCount {
  total: number;
  have: number;
  onOrder: number;
  wanted: number;
  missing: number;
  extras: number;
}

export interface SeriesProgress {
  seriesId: string;
  entries: EntryProgress[];
  /** The main run and the special runs, counted apart ("50 of 50 · specials 3 of 6"). */
  regular: ProgressCount;
  special: ProgressCount;
}

const emptyCount = (): ProgressCount => ({ total: 0, have: 0, onOrder: 0, wanted: 0, missing: 0, extras: 0 });

/**
 * Worked out from items every time, never stored (data-model §4 `series`): have = at least one
 * owned item, on order = a preordered one and none owned, wanted = on the wish list only,
 * missing = none of these. Owned items beyond the first are extras; sold, traded, lost and the
 * like count as gone; items in the trash are left out.
 */
export function seriesProgress(db: Db, collectionId: string, seriesId: string): SeriesProgress {
  liveSeries(db, collectionId, seriesId);
  const entries = listSeriesEntries(db, collectionId, seriesId);
  const productIds = [...new Set(entries.flatMap((e) => e.productIds))];
  const byProduct = new Map<string, { owned: number; preordered: number; wishlist: number }>();
  for (let i = 0; i < productIds.length; i += 500) {
    for (const r of db
      .select({ productId: items.productId, status: items.status, n: sql<number>`count(*)` })
      .from(items)
      .where(
        and(
          eq(items.collectionId, collectionId),
          inArray(items.productId, productIds.slice(i, i + 500)),
          isNull(items.deletedAt),
          inArray(items.status, ['owned', 'preordered', 'wishlist']),
        ),
      )
      .groupBy(items.productId, items.status)
      .all()) {
      if (!r.productId) continue;
      const c = byProduct.get(r.productId) ?? { owned: 0, preordered: 0, wishlist: 0 };
      c[r.status as 'owned' | 'preordered' | 'wishlist'] += r.n;
      byProduct.set(r.productId, c);
    }
  }
  const counts = { regular: emptyCount(), special: emptyCount() };
  const out: EntryProgress[] = entries.map((entry) => {
    let owned = 0;
    let preordered = 0;
    let wishlist = 0;
    const releases = entry.productIds.map((productId) => {
      const c = byProduct.get(productId);
      owned += c?.owned ?? 0;
      preordered += c?.preordered ?? 0;
      wishlist += c?.wishlist ?? 0;
      return { productId, owned: c?.owned ?? 0 };
    });
    const state: EntryState = owned > 0 ? 'have' : preordered > 0 ? 'on_order' : wishlist > 0 ? 'wanted' : 'missing';
    const extras = Math.max(owned - 1, 0);
    const count = counts[entry.kind];
    count.total++;
    count.extras += extras;
    if (state === 'have') count.have++;
    else if (state === 'on_order') count.onOrder++;
    else if (state === 'wanted') count.wanted++;
    else count.missing++;
    return { entry, state, owned, extras, releases };
  });
  return { seriesId, entries: out, ...counts };
}

// --- Merge ------------------------------------------------------------------------------

/**
 * Before merging series `loserId` into `winnerId` (reference merge): refused, saying why, when
 * both have a live entry with the same number or the same catalog entry is in both, since one
 * car must never fill two places. Otherwise the generic merge moves the entries, and the
 * composite key's ON UPDATE CASCADE carries their links along.
 */
export function assertSeriesMergeable(db: Db, loserId: string, winnerId: string): void {
  // A catalog link is never lost silently (SR6 design): the winner keeps its own.
  const [loserRow, winnerRow] = [loserId, winnerId].map((id) =>
    db.select({ name: series.name, communityId: series.communityId }).from(series).where(eq(series.id, id)).get(),
  );
  if (loserRow?.communityId && !winnerRow?.communityId)
    throw new CoreError(
      'merge_invalid',
      msg('series.mergeCopiedIntoLocal', { loser: loserRow.name, winner: winnerRow?.name ?? '' }),
    );
  const loser = db.select().from(seriesEntries).where(eq(seriesEntries.seriesId, loserId)).all();
  const winner = db.select().from(seriesEntries).where(eq(seriesEntries.seriesId, winnerId)).all();
  const liveWinnerNumbers = new Map(
    winner.filter((e) => e.deletedAt === null && e.numberNorm).map((e) => [e.numberNorm, e]),
  );
  const sameNumber = loser
    .filter((e) => e.deletedAt === null && e.numberNorm && liveWinnerNumbers.has(e.numberNorm))
    .map(entryName);
  if (sameNumber.length) {
    throw new CoreError('merge_invalid', msg('series.mergeSameNumber', { entries: sameNumber.slice(0, 5).join(', ') }));
  }
  const linksOf = (seriesId: string) =>
    db
      .select({ productId: seriesEntryProducts.productId, entryId: seriesEntryProducts.entryId })
      .from(seriesEntryProducts)
      .where(eq(seriesEntryProducts.seriesId, seriesId))
      .all();
  const winnerByProduct = new Map(linksOf(winnerId).map((l) => [l.productId, l.entryId]));
  const byId = new Map([...loser, ...winner].map((e) => [e.id, e]));
  // "#45 Utah / #46 Utah? (in the trash)": both places, so the right link can be found.
  const label = (entryId: string) => {
    const e = byId.get(entryId);
    if (!e) return '?';
    return e.deletedAt === null ? entryName(e) : T('series.inTrash', { entry: entryName(e) });
  };
  const sharedLinks = linksOf(loserId).filter((l) => winnerByProduct.has(l.productId));
  const names = new Map(
    sharedLinks.length
      ? db
          .select({ id: products.id, name: products.name, number: products.catalogNumberRaw })
          .from(products)
          .where(
            inArray(
              products.id,
              sharedLinks.slice(0, 5).map((l) => l.productId),
            ),
          )
          .all()
          .map((p) => [p.id, p.number ? `${p.name} (${p.number})` : p.name])
      : [],
  );
  // 'Ohio rerun (8501) in #14 Ohio / #14 Ohio (in the trash)': which car, and both places.
  const shared = sharedLinks.map(
    (l) =>
      `${names.get(l.productId) ?? '?'}: ${label(winnerByProduct.get(l.productId) as string)} / ${label(l.entryId)}`,
  );
  if (shared.length) {
    throw new CoreError('merge_invalid', msg('series.mergeSameCar', { entries: shared.slice(0, 5).join(', ') }));
  }
}
