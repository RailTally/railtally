// The add-item and Edit forms' "Part of a series?" (roadmap 6.3 SR4; data-model §4 `series`):
// put a catalog entry at a number in a series, making the place when the number is new, or
// take it out. Unlike the import, which never moves a car, this is someone saying where the
// car goes, so a car already at another place of that series moves there.

import type { Db } from '@railtally/db';
import { products, seriesEntries, seriesEntryProducts } from '@railtally/db/schema';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';
import { normalizeName } from '../normalize.ts';
import { getReference } from '../reference/service.ts';
import { parseInput, text } from '../validation.ts';
import {
  cleanSeriesNumber,
  createSeriesEntry,
  linkSeriesProduct,
  normalizeSeriesNumber,
  type SeriesEntryRow,
  unlinkSeriesProduct,
} from './service.ts';

const PlaceInput = z.strictObject({
  /** "14", "#14", "DC"; empty for an unnumbered place named like the car. */
  number: text(20).nullable().optional(),
  /** The place's name when it's new; the catalog entry's name when left out. */
  label: text(120).nullable().optional(),
});

export interface PlaceResult {
  entry: SeriesEntryRow;
  /** The place was made for this car. */
  created: boolean;
  /** The car was taken off this place of the series to go here ("#13 Ohio"). */
  movedFrom: string | null;
}

function liveProduct(db: Db, collectionId: string, productId: string) {
  const p = db
    .select({ id: products.id, name: products.name, deletedAt: products.deletedAt })
    .from(products)
    .where(and(eq(products.collectionId, collectionId), eq(products.id, productId)))
    .get();
  if (!p || p.deletedAt !== null) throw new CoreError('not_found', msg('series.productNotFound'));
  return p;
}

function liveSeriesRow(db: Db, collectionId: string, seriesId: string) {
  const s = getReference(db, collectionId, 'series', seriesId);
  if (s.deletedAt !== null || s.mergedIntoId !== null) throw new CoreError('not_found', msg('series.seriesGone'));
  return s;
}

/** Puts the catalog entry at `number` in the series, in one transaction with its audit entries. */
export function setProductSeriesPlace(
  db: Db,
  ctx: Context,
  productId: string,
  seriesId: string,
  input: unknown,
): PlaceResult {
  const data = parseInput(PlaceInput, input);
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const product = liveProduct(t, ctx.collectionId, productId);
    liveSeriesRow(t, ctx.collectionId, seriesId);
    const number = cleanSeriesNumber(data.number);
    const numberNorm = normalizeSeriesNumber(number);
    const label = (data.label?.trim() || product.name).slice(0, 120);
    const live = t
      .select()
      .from(seriesEntries)
      .where(and(eq(seriesEntries.seriesId, seriesId), isNull(seriesEntries.deletedAt)))
      .all();
    let entry = numberNorm
      ? live.find((e) => e.numberNorm === numberNorm)
      : live.find((e) => !e.numberNorm && normalizeName(e.label) === normalizeName(label));
    const current = t
      .select({ entryId: seriesEntryProducts.entryId })
      .from(seriesEntryProducts)
      .where(and(eq(seriesEntryProducts.seriesId, seriesId), eq(seriesEntryProducts.productId, productId)))
      .get();
    if (entry && current?.entryId === entry.id) return { entry, created: false, movedFrom: null };
    let movedFrom: string | null = null;
    if (current) {
      const from = live.find((e) => e.id === current.entryId);
      // A place in the trash still holds the car; say so instead of moving it out silently.
      if (!from) {
        throw new CoreError(
          'validation_failed',
          msg('series.alreadyInTrashedEntry', { entry: trashedName(t, current.entryId) }),
        );
      }
      unlinkSeriesProduct(t, ctx, from.id, productId);
      movedFrom = from.number ? `#${from.number} ${from.label}` : from.label;
    }
    let created = false;
    if (!entry) {
      entry = createSeriesEntry(t, ctx, seriesId, { number, label });
      created = true;
    }
    linkSeriesProduct(t, ctx, entry.id, productId);
    return { entry, created, movedFrom };
  });
}

function trashedName(db: Db, entryId: string): string {
  const e = db.select().from(seriesEntries).where(eq(seriesEntries.id, entryId)).get();
  return e ? (e.number ? `#${e.number} ${e.label}` : e.label) : '?';
}

/** Takes the catalog entry out of the series (its place stays, as missing or with its other cars). */
export function removeProductFromSeries(db: Db, ctx: Context, productId: string, seriesId: string): void {
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    const current = t
      .select({ entryId: seriesEntryProducts.entryId })
      .from(seriesEntryProducts)
      .where(
        and(
          eq(seriesEntryProducts.collectionId, ctx.collectionId),
          eq(seriesEntryProducts.seriesId, seriesId),
          eq(seriesEntryProducts.productId, productId),
        ),
      )
      .get();
    if (current) unlinkSeriesProduct(t, ctx, current.entryId, productId);
  });
}
