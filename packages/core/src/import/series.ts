// The Series and Series # import columns (roadmap 6.3 SR2; data-model §4 `series`).
//
//  - A row with a Series puts its car (its catalog entry) in that series: at the entry with its
//    Series #, or, without one, at the unnumbered entry named like the car. Missing series and
//    entries are made; a new entry is named after the row's Name / model.
//  - The link belongs to the catalog entry, so it reaches every copy of that car. A car already
//    in another entry of that series is left where it is, with a warning; nothing is moved.
//  - Apply records each entry and link it creates (import_batch_rows: `series_entry`,
//    `series_link`; a new series is a list entry like any other). Undo removes exactly those,
//    unless used since: an entry edited or given another car by hand keeps its links, and a
//    catalog entry the undo keeps keeps its place.

import type { Db } from '@railtally/db';
import { type importBatchRows, items, seriesEntries, seriesEntryProducts } from '@railtally/db/schema';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Context } from '../common.ts';
import { messageText as T } from '../messages.ts';
import { normalizeName } from '../normalize.ts';
import {
  createSeriesEntry,
  deleteSeriesEntry,
  entryName,
  getSeriesEntry,
  linkSeriesProduct,
  normalizeSeriesNumber,
  type SeriesEntryRow,
  seriesLabelKey,
  unlinkSeriesProduct,
} from '../series/service.ts';
import type { PlannedRow, RefPick } from './plan.ts';

export interface SeriesImportSummary {
  /** Places (entries) the import adds to series. */
  newEntries: number;
  /** Cars (catalog entries) it puts in a series. */
  links: number;
  /** Of those, links to catalog entries you already had: every copy you own joins too. */
  linksToExisting: number;
  /** Owned items of those existing catalog entries, each counted once. */
  ownedJoining: number;
}

/** Entry numbers are at most this long (series/service.ts). */
const NUMBER_MAX = 20;
/** Entry labels are at most this long. */
const LABEL_MAX = 120;

const seriesKey = (p: Exclude<RefPick, null>) => ('id' in p ? `id:${p.id}` : `new:${normalizeName(p.new)}`);
const labelOf = (r: PlannedRow) => r.productName.slice(0, LABEL_MAX);
const entryKey = (r: PlannedRow) => {
  const n = normalizeSeriesNumber(r.seriesNumber);
  return n ? `n:${n}` : `l:${seriesLabelKey(labelOf(r))}`;
};

/** The live entry of a series a row means: same number, or unnumbered with the same name. */
function findEntry(db: Db, seriesId: string, r: PlannedRow): SeriesEntryRow | undefined {
  const norm = normalizeSeriesNumber(r.seriesNumber);
  const live = db
    .select()
    .from(seriesEntries)
    .where(and(eq(seriesEntries.seriesId, seriesId), isNull(seriesEntries.deletedAt)))
    .all();
  if (norm) return live.find((e) => e.numberNorm === norm);
  const label = seriesLabelKey(labelOf(r));
  return live.find((e) => !e.numberNorm && seriesLabelKey(e.label) === label);
}

/** Where a catalog entry already sits in a series, if anywhere (trashed entries too). */
function placeOf(db: Db, seriesId: string, productId: string): string | null {
  return (
    db
      .select({ entryId: seriesEntryProducts.entryId })
      .from(seriesEntryProducts)
      .where(and(eq(seriesEntryProducts.seriesId, seriesId), eq(seriesEntryProducts.productId, productId)))
      .get()?.entryId ?? null
  );
}

const describe = (e: SeriesEntryRow) =>
  e.deletedAt === null ? entryName(e) : T('series.inTrash', { entry: entryName(e) });

/** Checks each row's series place and counts what the import would add (planImport). */
export function planSeriesRows(db: Db, collectionId: string, live: PlannedRow[]): SeriesImportSummary {
  const target = new Map<string, { entry: string; row: number }>(); // series + car → its place
  const newEntries = new Set<string>();
  const existingProducts = new Set<string>();
  let links = 0;
  let linksToExisting = 0;
  for (const r of live) {
    if (!r.series) continue;
    if (r.seriesNumber && r.seriesNumber.length > NUMBER_MAX) {
      r.warnings.push(T('import.seriesNumberTooLong', { max: NUMBER_MAX }));
      r.seriesLink = false;
      continue;
    }
    const sk = seriesKey(r.series);
    const existing = 'id' in r.series ? findEntry(db, r.series.id, r) : undefined;
    const place = existing ? `e:${existing.id}` : `${sk}|${entryKey(r)}`;
    if (r.existingProductId && 'id' in r.series) {
      const at = placeOf(db, r.series.id, r.existingProductId);
      if (at) {
        r.seriesLink = false;
        if (at !== existing?.id) {
          r.warnings.push(T('import.seriesAlreadyIn', { entry: describe(getSeriesEntry(db, collectionId, at)) }));
        }
        continue;
      }
    }
    const car = `${sk}|${r.existingProductId ?? `new:${r.productKey}`}`;
    const before = target.get(car);
    if (before && before.entry !== place) {
      r.warnings.push(T('import.seriesTwoPlaces', { row: before.row }));
      r.seriesLink = false;
      continue;
    }
    if (!existing) newEntries.add(place);
    if (!before) {
      target.set(car, { entry: place, row: r.row });
      links++;
      // Counted per series (one catalog entry can join two); owned copies once per catalog entry.
      if (r.existingProductId) {
        linksToExisting++;
        existingProducts.add(r.existingProductId);
      }
    }
  }
  const ids = [...existingProducts];
  let ownedJoining = 0;
  for (let i = 0; i < ids.length; i += 500) {
    ownedJoining +=
      db
        .select({ n: sql<number>`count(*)` })
        .from(items)
        .where(
          and(
            eq(items.collectionId, collectionId),
            inArray(items.productId, ids.slice(i, i + 500)),
            eq(items.status, 'owned'),
            isNull(items.deletedAt),
          ),
        )
        .get()?.n ?? 0;
  }
  return { newEntries: newEntries.size, links, linksToExisting, ownedJoining };
}

/** Carries out the rows' series places (applyImport, inside its transaction). */
export function applySeriesRows(
  t: Db,
  ctx: Context,
  live: PlannedRow[],
  productByRow: Map<number, string>,
  pickSeries: (p: RefPick, row: number) => string | null,
  record: (type: string, id: string, row: number) => void,
): SeriesPlaced {
  const entries = new Map<string, string>(); // series id + entry key → entry id
  const made = new Set<string>(); // entries this import created
  for (const r of live) {
    if (!r.series || !r.seriesLink) continue;
    const productId = productByRow.get(r.row);
    const seriesId = pickSeries(r.series, r.row);
    if (!productId || !seriesId) continue;
    // Already in this series (another row put it there, or it was there): left where it is.
    if (placeOf(t, seriesId, productId)) continue;
    const key = `${seriesId}|${entryKey(r)}`;
    let entryId = entries.get(key) ?? findEntry(t, seriesId, r)?.id;
    if (!entryId) {
      entryId = createSeriesEntry(t, ctx, seriesId, { number: r.seriesNumber, label: labelOf(r) }).id;
      made.add(entryId);
      record('series_entry', entryId, r.row);
    }
    entries.set(key, entryId);
    record('series_link', linkSeriesProduct(t, ctx, entryId, productId).linkId, r.row);
  }
  // What each already-existing place looked like when the import finished: undo compares with
  // this, not with the clock, so an edit in the same millisecond is still seen (W23).
  const placed: SeriesPlaced = {};
  for (const id of new Set(entries.values())) {
    if (made.has(id)) continue;
    const e = t.select({ version: seriesEntries.version }).from(seriesEntries).where(eq(seriesEntries.id, id)).get();
    if (!e) continue;
    placed[id] = {
      version: e.version,
      links: t
        .select({ id: seriesEntryProducts.id })
        .from(seriesEntryProducts)
        .where(eq(seriesEntryProducts.entryId, id))
        .all()
        .map((l) => l.id),
    };
  }
  return placed;
}

/** Places that already existed and got a car from an import: their version and links right after it. */
export type SeriesPlaced = Record<string, { version: number; links: string[] }>;

export interface SeriesUndoPlan {
  /** Links to remove: [link id, entry id, product id]. */
  removeLinks: [string, string, string][];
  /** Entries this import made that go to the trash. */
  trashEntries: string[];
  kept: { type: 'series_entry'; id: string; name: string; reason: string }[];
}

/**
 * What undo does with the series places an import made. A link goes unless its entry was edited
 * or given another car by hand since, or its catalog entry stays (`keptProducts`). An entry the
 * import made goes once none of its links stay and it wasn't edited since.
 */
export function planSeriesUndo(
  db: Db,
  rows: (typeof importBatchRows.$inferSelect)[],
  appliedAt: number,
  keptProducts: Set<string>,
  placed?: SeriesPlaced,
): SeriesUndoPlan {
  const linkIds = rows.filter((r) => r.targetType === 'series_link').map((r) => r.targetId);
  const madeEntries = new Set(rows.filter((r) => r.targetType === 'series_entry').map((r) => r.targetId));
  const links = linkIds.length
    ? db.select().from(seriesEntryProducts).where(inArray(seriesEntryProducts.id, linkIds)).all()
    : [];
  const ours = new Set(links.map((l) => l.id));
  const entryIds = [...new Set([...links.map((l) => l.entryId), ...madeEntries])];
  const entryRows = entryIds.length
    ? db.select().from(seriesEntries).where(inArray(seriesEntries.id, entryIds)).all()
    : [];
  const byId = new Map(entryRows.map((e) => [e.id, e]));
  const allLinks = entryIds.length
    ? db.select().from(seriesEntryProducts).where(inArray(seriesEntryProducts.entryId, entryIds)).all()
    : [];
  /** Why an entry counts as used since the import, or null. */
  const usedSince = (e: SeriesEntryRow): string | null => {
    // Versions and link ids, not times: an edit or a hand-added car in the same millisecond as
    // the import still counts (W23). A place the import made starts at version 1 with only its
    // own links. One that was already there is compared with what it was right after the import
    // (`placed`); a batch from before that record falls back to the clock.
    const was = placed?.[e.id];
    const edited = madeEntries.has(e.id) ? e.version > 1 : was ? e.version > was.version : e.updatedAt > appliedAt;
    if (edited) return T('import.kept.seriesEdited');
    const handAdded = allLinks.some(
      (l) =>
        l.entryId === e.id &&
        !ours.has(l.id) &&
        (madeEntries.has(e.id) ? true : was ? !was.links.includes(l.id) : l.createdAt >= appliedAt),
    );
    return handAdded ? T('import.kept.seriesCarAdded') : null;
  };
  const kept = new Map<string, string>();
  const removeLinks: [string, string, string][] = [];
  for (const l of links) {
    const e = byId.get(l.entryId);
    if (!e) continue;
    // A place in the trash isn't in use: its version moved when it was trashed, not edited.
    if (e.deletedAt !== null && !keptProducts.has(l.productId)) {
      removeLinks.push([l.id, l.entryId, l.productId]);
      continue;
    }
    const why = keptProducts.has(l.productId) ? T('import.kept.seriesCarKept') : usedSince(e);
    if (why) {
      if (!kept.has(e.id)) kept.set(e.id, why);
      continue;
    }
    removeLinks.push([l.id, l.entryId, l.productId]);
  }
  const removing = new Set(removeLinks.map(([id]) => id));
  const trashEntries: string[] = [];
  for (const id of madeEntries) {
    const e = byId.get(id);
    if (!e || e.deletedAt !== null) continue;
    const why = kept.get(id) ?? usedSince(e);
    const linksLeft = allLinks.some((l) => l.entryId === id && !removing.has(l.id));
    if (why || linksLeft) {
      if (!kept.has(id)) kept.set(id, why ?? T('import.kept.seriesCarAdded'));
      continue;
    }
    trashEntries.push(id);
  }
  return {
    removeLinks,
    trashEntries,
    kept: [...kept].map(([id, reason]) => ({
      type: 'series_entry' as const,
      id,
      name: entryName(byId.get(id) as SeriesEntryRow),
      reason,
    })),
  };
}

/** Removes the links and entries planSeriesUndo said go (inside undoImport's transaction). */
export function undoSeriesRows(t: Db, ctx: Context, plan: SeriesUndoPlan): number {
  let removed = 0;
  for (const [linkId, entryId, productId] of plan.removeLinks) {
    // Only the link this import made: one taken off and put back by hand since has a new id.
    const still = t
      .select({ id: seriesEntryProducts.id })
      .from(seriesEntryProducts)
      .where(eq(seriesEntryProducts.id, linkId))
      .get();
    if (!still) continue;
    unlinkSeriesProduct(t, ctx, entryId, productId);
    removed++;
  }
  for (const id of plan.trashEntries) {
    // Its series may be in the trash by now: the place goes with the rest of the import anyway.
    deleteSeriesEntry(t, ctx, id, { seriesGone: 'allow' });
    removed++;
  }
  return removed;
}
