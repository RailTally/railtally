// What the Series page shows (roadmap 6.3 SR3; data-model §4 `series`): every series with its
// progress, one series in detail (entries, releases, the items behind them, total paid), and
// adding a pasted list of entries.

import type { Db } from '@railtally/db';
import { collections, items, products, series, seriesEntries } from '@railtally/db/schema';
import { SERIES_ENTRY_KINDS } from '@railtally/shared';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { Context } from '../common.ts';
import { normalizeName } from '../normalize.ts';
import { itemCost } from '../orders/cost.ts';
import { getReference } from '../reference/service.ts';
import { parseInput, text } from '../validation.ts';
import { parseSeriesPaste } from './paste.ts';
import {
  createSeriesEntry,
  entryName,
  normalizeSeriesNumber,
  type ProgressCount,
  type SeriesProgress,
  seriesProgress,
} from './service.ts';

export interface SeriesOverview {
  id: string;
  name: string;
  manufacturerId: string | null;
  description: string | null;
  hidden: boolean;
  version: number;
  /** Linked to the community catalog (copied from it, or sent and published). */
  fromCatalog: boolean;
  regular: ProgressCount;
  special: ProgressCount;
}

/** Every live series of the collection (hidden ones too, marked), with its progress, by name. */
export function listSeriesOverview(db: Db, collectionId: string): SeriesOverview[] {
  return db
    .select()
    .from(series)
    .where(and(eq(series.collectionId, collectionId), isNull(series.deletedAt), isNull(series.mergedIntoId)))
    .orderBy(asc(series.nameNorm), asc(series.id))
    .all()
    .map((s) => {
      const p = seriesProgress(db, collectionId, s.id);
      return {
        id: s.id,
        name: s.name,
        manufacturerId: s.manufacturerId,
        description: s.description,
        hidden: s.hidden,
        version: s.version,
        fromCatalog: s.communityId !== null,
        regular: p.regular,
        special: p.special,
      };
    });
}

export interface SeriesItemRef {
  id: string;
  productId: string;
  status: 'owned' | 'preordered' | 'wishlist';
  name: string | null;
}

export interface SeriesDetail extends SeriesProgress {
  series: ReturnType<typeof getReference>;
  /** The linked catalog entries, for naming releases ("Ohio rerun (8501)"). */
  products: { id: string; name: string; catalogNumberRaw: string | null }[];
  /** Owned, preordered and wished-for items of those catalog entries (trashed ones left out). */
  items: SeriesItemRef[];
  /** What the owned items cost, in the collection's currency; `unknown` counts those it can't tell. */
  paid: { currency: string; totalMinor: number; unknown: number };
}

export function seriesDetail(db: Db, collectionId: string, seriesId: string): SeriesDetail {
  const progress = seriesProgress(db, collectionId, seriesId);
  const productIds = [...new Set(progress.entries.flatMap((e) => e.entry.productIds))];
  const productRows: SeriesDetail['products'] = [];
  const itemRows: SeriesItemRef[] = [];
  for (let i = 0; i < productIds.length; i += 500) {
    const chunk = productIds.slice(i, i + 500);
    productRows.push(
      ...db
        .select({ id: products.id, name: products.name, catalogNumberRaw: products.catalogNumberRaw })
        .from(products)
        .where(and(eq(products.collectionId, collectionId), inArray(products.id, chunk)))
        .all(),
    );
    for (const r of db
      .select({ id: items.id, productId: items.productId, status: items.status, name: items.name })
      .from(items)
      .where(
        and(
          eq(items.collectionId, collectionId),
          inArray(items.productId, chunk),
          isNull(items.deletedAt),
          inArray(items.status, ['owned', 'preordered', 'wishlist']),
        ),
      )
      .orderBy(asc(items.createdAt), asc(items.id))
      .all()) {
      if (r.productId) itemRows.push({ ...r, productId: r.productId, status: r.status as SeriesItemRef['status'] });
    }
  }
  const currency =
    db.select({ base: collections.baseCurrency }).from(collections).where(eq(collections.id, collectionId)).get()
      ?.base ?? '';
  let totalMinor = 0;
  let unknown = 0;
  for (const it of itemRows) {
    if (it.status !== 'owned') continue;
    const cost = itemCost(db, collectionId, it.id);
    if (cost.totalMinor === null || cost.currency !== currency) unknown++;
    else totalMinor += cost.totalMinor;
  }
  return {
    ...progress,
    series: getReference(db, collectionId, 'series', seriesId),
    products: productRows,
    items: itemRows,
    paid: { currency, totalMinor, unknown },
  };
}

// --- Pasting a list of entries ----------------------------------------------------------

const PasteInput = z.strictObject({
  text: z.string().max(100_000),
  kind: z.enum(SERIES_ENTRY_KINDS).optional(),
  note: text(200).nullable().optional(),
  /** Only say what would happen. */
  dryRun: z.boolean().optional(),
});

export interface PasteResult {
  /** The entries added (or that would be), as "#14 Ohio". */
  added: string[];
  /** Lines left out: the number or unnumbered name is already in the series, or repeated in the paste. */
  skipped: { line: number; text: string; entry: string }[];
  problems: ReturnType<typeof parseSeriesPaste>['problems'];
}

/**
 * Adds the pasted entries the series doesn't have yet, in one transaction (all or none). An
 * entry it has (same number, or unnumbered with the same name) is skipped and named, never
 * changed. Entries get the chosen kind and note ("special", "NCS members only").
 */
export function pasteSeriesEntries(db: Db, ctx: Context, seriesId: string, input: unknown): PasteResult {
  const data = parseInput(PasteInput, input);
  const parsed = parseSeriesPaste(data.text);
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    // Throws when the series is gone, before anything is planned.
    seriesProgress(t, ctx.collectionId, seriesId);
    const live = t
      .select()
      .from(seriesEntries)
      .where(and(eq(seriesEntries.seriesId, seriesId), isNull(seriesEntries.deletedAt)))
      .all();
    const seen = new Map<string, string>();
    for (const e of live) seen.set(keyOf(e.numberNorm, e.label), entryName(e));
    const result: PasteResult = { added: [], skipped: [], problems: parsed.problems };
    for (const p of parsed.entries) {
      const key = keyOf(normalizeSeriesNumber(p.number), p.label);
      const already = seen.get(key);
      const shown = entryName({ number: p.number, label: p.label });
      if (already) {
        result.skipped.push({ line: p.line, text: shown, entry: already });
        continue;
      }
      seen.set(key, shown);
      if (!data.dryRun) {
        const row = createSeriesEntry(t, ctx, seriesId, {
          number: p.number,
          label: p.label,
          kind: data.kind,
          note: data.note ?? null,
        });
        result.added.push(entryName(row));
      } else result.added.push(shown);
    }
    return result;
  });
}

const keyOf = (numberNorm: string | null, label: string) =>
  numberNorm ? `n:${numberNorm}` : `l:${normalizeName(label) ?? ''}`;
