// A series linked to the community catalog, later (SR6d, docs/community-catalog.md §6.7): Check
// for updates takes the catalog's newer revision, and Suggest these changes sends what you
// changed as one correction.
//
// Both compare three things: your series, the catalog's snapshot as last seen
// (`catalog_sent.published`) and, on an update, the catalog's new revision. Only what the catalog
// changed since the snapshot is offered (so a difference you kept is never asked again), and only
// what you changed against the snapshot is suggested. A place the catalog took out is offered as
// a removal and never done by itself: it may still hold your cars.

import type { Db } from '@railtally/db';
import { products, series, seriesEntries } from '@railtally/db/schema';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';
import { getReference } from '../reference/service.ts';
import { parseInput } from '../validation.ts';
import {
  PublishedSeriesInput,
  SERIES_OFFER_FIELDS,
  type SeriesCatalogRecord,
  seriesRecord,
  setSeriesSendState,
} from './catalog.ts';
import { CatalogSeriesInput, seriesHasProduct } from './copy.ts';
import {
  entryName,
  linkSeriesProduct,
  listSeriesEntries,
  normalizeSeriesNumber,
  type SeriesEntryView,
} from './service.ts';

type SeriesRow = typeof series.$inferSelect;
type Field = (typeof SERIES_OFFER_FIELDS)[number];

function linkedSeries(db: Db, collectionId: string, seriesId: string): SeriesRow {
  const s = getReference(db, collectionId, 'series', seriesId) as unknown as SeriesRow;
  if (s.deletedAt !== null || s.mergedIntoId !== null) throw new CoreError('not_found', msg('series.seriesGone'));
  if (!s.communityId || !seriesRecord(s).published)
    throw new CoreError('validation_failed', msg('series.catalogNotLinked'));
  return s;
}

/** Your catalog cars in a place: the catalog ids of products copied from it. */
function catalogCarsOf(db: Db, collectionId: string, e: SeriesEntryView): string[] {
  if (!e.productIds.length) return [];
  return db
    .select({ communityId: products.communityId })
    .from(products)
    .where(
      and(
        eq(products.collectionId, collectionId),
        inArray(products.id, e.productIds),
        eq(products.source, 'community'),
        isNull(products.deletedAt),
      ),
    )
    .all()
    .map((p) => p.communityId)
    .filter((id): id is string => Boolean(id));
}

// --- Suggest these changes -----------------------------------------------------------------------

export interface SeriesCorrection {
  /** `name`, `<entry id>:<field>`, `<entry id>:cars`, `new:<entry id>` or `remove:<catalog entry id>`. */
  key: string;
  kind: 'name' | Field | 'cars' | 'new' | 'remove';
  /** The place as it reads here (or in the catalog, for a removal); null for the name. */
  place: string | null;
  mine: string | null;
  catalog: string | null;
}

/**
 * What you changed against the catalog's copy and could suggest. A place you put in the trash is
 * listed as a removal (suggested only when ticked); an offer still waiting for Apply / Keep mine
 * isn't a change of yours yet, so it isn't listed.
 */
export function seriesCorrections(
  db: Db,
  collectionId: string,
  seriesId: string,
): { corrections: SeriesCorrection[]; dismissed: number } {
  const s = getReference(db, collectionId, 'series', seriesId) as unknown as SeriesRow;
  const record = seriesRecord(s);
  const published = record.published;
  if (!s.communityId || !published || s.deletedAt !== null || s.catalogSendState === 'submitted')
    return { corrections: [], dismissed: 0 };
  const waiting = new Set(s.catalogOffers ?? []);
  const theirs = new Map(published.entries.map((e) => [e.id, e]));
  // Trashed places too: one that was the catalog's is offered as a removal.
  const all = listSeriesEntries(db, collectionId, seriesId, { includeTrashed: true });
  const out: SeriesCorrection[] = [];
  if (s.name !== published.name && !waiting.has('name'))
    out.push({ key: 'name', kind: 'name', place: null, mine: s.name, catalog: published.name });
  for (const e of all) {
    const t = e.communityEntryId ? theirs.get(e.communityEntryId) : undefined;
    if (e.deletedAt !== null) {
      if (t && !all.some((x) => x.deletedAt === null && x.communityEntryId === t.id))
        out.push({ key: `remove:${t.id}`, kind: 'remove', place: entryName(t), mine: null, catalog: entryName(t) });
      continue;
    }
    if (!t) {
      // A place the catalog took out waits for Apply / Keep mine first.
      if (waiting.has(`remove:${e.id}`)) continue;
      // `mine` is the place's note: it goes with the place, so the list shows it before sending.
      out.push({ key: `new:${e.id}`, kind: 'new', place: entryName(e), mine: e.note ?? null, catalog: null });
      continue;
    }
    for (const f of SERIES_OFFER_FIELDS) {
      const key = `${e.id}:${f}`;
      if ((e[f] ?? null) !== (t[f] ?? null) && !waiting.has(key))
        out.push({ key, kind: f, place: entryName(e), mine: e[f] ?? null, catalog: t[f] ?? null });
    }
    const extra = catalogCarsOf(db, collectionId, e).filter((id) => !t.productIds.includes(id));
    if (extra.length)
      out.push({ key: `${e.id}:cars`, kind: 'cars', place: entryName(e), mine: String(extra.length), catalog: null });
  }
  const dismissed = new Set(record.dismissed ?? []);
  return {
    corrections: out.filter((c) => !dismissed.has(c.key)),
    dismissed: out.filter((c) => dismissed.has(c.key)).length,
  };
}

/** A correction as it goes to the catalog (`kind: 'update'`, without `sendId`). */
export interface SeriesCorrectionSend {
  kind: 'update';
  seriesId: string;
  baseRevision: number;
  name?: string;
  entries: {
    entryId?: string;
    /** New places only: where it goes in the catalog's list. */
    position?: number;
    number: string | null;
    label: string;
    kind: 'regular' | 'special';
    note: string | null;
    productIds: string[];
  }[];
  remove: string[];
  sourceNote: string | null;
}

/** The ticked corrections as one update, based on the revision last seen. */
export function buildSeriesCorrection(
  db: Db,
  collectionId: string,
  seriesId: string,
  keys: string[],
  sourceNote: string | null,
): { send: SeriesCorrectionSend; newEntryIds: string[] } {
  const s = linkedSeries(db, collectionId, seriesId);
  const published = seriesRecord(s).published as NonNullable<SeriesCatalogRecord['published']>;
  const offered = new Map(seriesCorrections(db, collectionId, seriesId).corrections.map((c) => [c.key, c]));
  const picked = [...new Set(keys)].filter((k) => offered.has(k));
  if (!picked.length) throw new CoreError('validation_failed', msg('series.catalogNothingPicked'));
  const theirs = new Map(published.entries.map((e) => [e.id, e]));
  const entries = new Map(listSeriesEntries(db, collectionId, seriesId).map((e) => [e.id, e]));
  const send: SeriesCorrectionSend = {
    kind: 'update',
    seriesId: s.communityId as string,
    baseRevision: s.communityRevision ?? 1,
    entries: [],
    remove: [],
    sourceNote,
  };
  if (picked.includes('name')) send.name = s.name;
  const changed = new Map<string, SeriesCorrectionSend['entries'][number]>();
  const newEntryIds: string[] = [];
  // Each new place goes at a position of its own after the catalog's last one (where the catalog
  // would put it anyway), so the approval can find it there even if a reviewer renamed it.
  let lastPosition = Math.max(0, ...published.entries.map((e) => e.position));
  for (const key of picked) {
    if (key === 'name') continue;
    if (key.startsWith('remove:')) {
      send.remove.push(key.slice(7));
      continue;
    }
    if (key.startsWith('new:')) {
      const e = entries.get(key.slice(4)) as SeriesEntryView;
      newEntryIds.push(e.id);
      send.entries.push({
        position: Math.min(++lastPosition, 1_000_000),
        number: e.number,
        label: e.label,
        kind: e.kind,
        note: e.note,
        productIds: catalogCarsOf(db, collectionId, e),
      });
      continue;
    }
    const [entryId, field] = key.split(':') as [string, Field | 'cars'];
    const e = entries.get(entryId) as SeriesEntryView;
    const t = theirs.get(e.communityEntryId as string);
    if (!t) continue;
    // A changed place goes whole: the catalog's values, with the ticked ones yours.
    const place = changed.get(t.id) ?? {
      entryId: t.id,
      number: t.number,
      label: t.label,
      kind: t.kind,
      note: t.note,
      productIds: [...t.productIds],
    };
    if (field === 'cars') place.productIds = [...new Set([...place.productIds, ...catalogCarsOf(db, collectionId, e)])];
    else (place as Record<Field, unknown>)[field] = e[field] ?? null;
    changed.set(t.id, place);
  }
  send.entries.push(...changed.values());
  return { send, newEntryIds };
}

/** After the catalog took the correction: waiting for review, the snapshot kept. */
export function markSeriesCorrectionSent(
  db: Db,
  ctx: Context,
  seriesId: string,
  built: { send: SeriesCorrectionSend; newEntryIds: string[] },
  submissionId: string,
  now = Date.now(),
): void {
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    const s = linkedSeries(t, ctx.collectionId, seriesId);
    const record = seriesRecord(s);
    setSeriesSendState(t, ctx, s, 'submitted', now, {
      catalogSubmissionId: submissionId,
      catalogReviewNote: null,
      catalogSent: { ...record, send: built.send, newEntryIds: built.newEntryIds } as never,
    });
  });
}

/** Don't suggest: the correction is hidden until shown again. */
export function dismissSeriesCorrection(db: Db, ctx: Context, seriesId: string, key: string | null): void {
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    const s = linkedSeries(t, ctx.collectionId, seriesId);
    const record = seriesRecord(s);
    const dismissed = key === null ? [] : [...new Set([...(record.dismissed ?? []), key])];
    t.update(series)
      .set({ catalogSent: { ...record, dismissed } as never })
      .where(eq(series.id, seriesId))
      .run();
  });
}

// --- Check for updates ---------------------------------------------------------------------------

export type SeriesUpdateOutcome = 'current' | 'updated';

/**
 * Takes the catalog's series as it is now. New cars in places are put in without asking (the
 * catalog's own fact, as when a car is copied); every name, number, kind or note the catalog
 * changed that you have differently, every new place and every place it took out is offered as
 * Apply / Keep mine.
 */
export function applySeriesUpdate(
  db: Db,
  ctx: Context,
  seriesId: string,
  input: unknown,
  now = Date.now(),
): { outcome: SeriesUpdateOutcome; offers: number } {
  const c = parseInput(CatalogSeriesInput, input);
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const s = linkedSeries(t, ctx.collectionId, seriesId);
    const record = seriesRecord(s);
    const old = record.published as NonNullable<SeriesCatalogRecord['published']>;
    if (c.id === s.communityId && c.revision <= (s.communityRevision ?? 0)) return { outcome: 'current', offers: 0 };
    const was = new Map(old.entries.map((e) => [e.id, e]));
    const now_ = new Map(c.entries.map((e) => [e.id, e]));
    const offers = new Set(s.catalogOffers ?? []);
    let added = 0;
    const offer = (key: string) => {
      if (!offers.has(key)) added++;
      offers.add(key);
    };
    if (c.id !== s.communityId) {
      // The catalog merged this series into another: its places have other ids. Each place is
      // matched again (by number, else name) and compared with what it was.
      const sameNumber = (a: { number: string | null; label: string }, b: { number: string | null; label: string }) =>
        a.number
          ? normalizeSeriesNumber(a.number) === normalizeSeriesNumber(b.number)
          : !b.number && a.label === b.label;
      for (const e of listSeriesEntries(t, ctx.collectionId, seriesId)) {
        const o = e.communityEntryId ? was.get(e.communityEntryId) : undefined;
        const p = o ? c.entries.find((x) => sameNumber(o, x)) : undefined;
        t.update(seriesEntries)
          .set({ communityEntryId: p?.id ?? null })
          .where(eq(seriesEntries.id, e.id))
          .run();
        if (o && p) was.set(p.id, o);
        // A place the merged series doesn't have: offered as a removal, as when a place is taken out.
        if (o && !p) offer(`remove:${e.id}`);
      }
    }
    const live = listSeriesEntries(t, ctx.collectionId, seriesId);
    if (c.name !== old.name && c.name !== s.name) offer('name');
    for (const e of live) {
      if (!e.communityEntryId) continue;
      const p = now_.get(e.communityEntryId);
      const o = was.get(e.communityEntryId);
      if (!p) {
        if (o) offer(`remove:${e.id}`);
        continue;
      }
      for (const f of SERIES_OFFER_FIELDS)
        if ((p[f] ?? null) !== (o?.[f] ?? null) && (e[f] ?? null) !== (p[f] ?? null)) offer(`${e.id}:${f}`);
      // New cars in the place: yours go in by themselves.
      for (const id of p.productIds.filter((x) => !(o?.productIds ?? []).includes(x))) {
        const copy = t
          .select({ id: products.id })
          .from(products)
          .where(
            and(eq(products.collectionId, ctx.collectionId), eq(products.communityId, id), isNull(products.deletedAt)),
          )
          .get();
        // Already somewhere in the series (a place in the trash too): left where it is.
        if (copy && !seriesHasProduct(t, seriesId, copy.id)) linkSeriesProduct(t, ctx, e.id, copy.id);
      }
    }
    const here = new Set(live.map((e) => e.communityEntryId).filter(Boolean));
    for (const p of c.entries) if (!was.has(p.id) && !here.has(p.id)) offer(`add:${p.id}`);
    const published = parseInput(PublishedSeriesInput, c);
    setSeriesSendState(t, ctx, s, s.catalogSendState, now, {
      communityId: c.id,
      communityRevision: c.revision,
      communityLicence: c.licence,
      communityCredit: c.credits[0] ?? s.communityCredit,
      catalogSent: { ...record, published } as never,
      catalogOffers: offers.size ? [...offers] : null,
    });
    return { outcome: 'updated', offers: added };
  });
}
