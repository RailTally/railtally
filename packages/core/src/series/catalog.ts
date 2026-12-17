// Sending a series to the community catalog (roadmap 6.3 SR6b; docs/community-catalog.md §6.7).
// What goes is the list only: the name, the maker's built-in key, and each place's number, name,
// kind, note and position, with the catalog ids of the cars in it that are linked to the
// catalog. Never what you own, prices, items, the description (it may be your own words or
// copied maker text) or a catalog entry the collection made itself: such a place goes without
// that car, and the send screen lists it so it can be sent as a product first.
//
// The rules for who may send (both install switches, a browser sign-in, an editor) are the
// server's, as for products. After approval the series is linked to the catalog's (community id,
// revision, licence) and each place to its catalog entry; whatever the reviewer changed is offered
// per field as Apply / Keep mine, never applied quietly.

import type { Db } from '@railtally/db';
import { products, series, seriesEntries, seriesEntryProducts } from '@railtally/db/schema';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { type Message, msg } from '../messages.ts';
import { waitingSubmissions } from '../products/catalog-link.ts';
import { getReference, updateReference } from '../reference/service.ts';
import {
  createSeriesEntry,
  deleteSeriesEntry,
  entryName,
  linkSeriesProduct,
  listSeriesEntries,
  normalizeSeriesNumber,
  updateSeriesEntry,
} from './service.ts';

type SeriesRow = typeof series.$inferSelect;

/** The catalog's highest place position (and the collection's: series service caps it the same). */
const MAX_POSITION = 1_000_000;
type SendState = SeriesRow['catalogSendState'];

/** One place as it goes to the catalog. */
export interface SeriesSendPlace {
  number: string | null;
  label: string;
  kind: 'regular' | 'special';
  note: string | null;
  position: number;
  productIds: string[];
}

/** A new series as it goes to the catalog (`POST /api/v1/series-submissions`, without `sendId`). */
export interface SeriesSend {
  kind: 'create';
  manufacturerKey: string;
  name: string;
  entries: SeriesSendPlace[];
  sourceNote: string | null;
}

/** A car in a place that stays behind: the catalog doesn't have it (it's the collection's own). */
export interface UnlinkedCar {
  place: string;
  productId: string;
  name: string;
  /**
   * Sent to the catalog and waiting for its answer: once RailTally hears it was approved, the car
   * is linked and goes with its place (`seriesWaitingCars` names the answers to ask for).
   */
  waiting: boolean;
}

export interface SeriesSendPreview {
  send: SeriesSend | null;
  /** The live places sent, in the order sent (to match the catalog's places after approval). */
  entryIds: string[];
  unlinked: UnlinkedCar[];
  /** Why it can't be sent (empty when it can). */
  reasons: Message[];
}

function seriesRow(db: Db, collectionId: string, seriesId: string): SeriesRow {
  const row = getReference(db, collectionId, 'series', seriesId) as unknown as SeriesRow;
  if (row.deletedAt !== null || row.mergedIntoId !== null) throw new CoreError('not_found', msg('series.seriesGone'));
  return row;
}

/** What would go to the catalog for this series, and why it can't, if it can't. */
export function seriesSendPreview(
  db: Db,
  collectionId: string,
  seriesId: string,
  sourceNote: string | null = null,
): SeriesSendPreview {
  const s = seriesRow(db, collectionId, seriesId);
  const reasons: Message[] = [];
  if (s.communityId && s.catalogSendState !== 'approved') reasons.push(msg('series.catalogFromCatalog'));
  if (s.catalogSendState === 'submitted') reasons.push(msg('series.catalogWaiting'));
  if (s.catalogSendState === 'approved') reasons.push(msg('series.catalogApproved'));
  let makerKey: string | null = null;
  if (!s.manufacturerId) reasons.push(msg('series.catalogNoMaker'));
  else {
    const maker = getReference(db, collectionId, 'manufacturer', s.manufacturerId);
    makerKey = maker.globalKey;
    if (!makerKey) reasons.push(msg('series.catalogMakerNotListed', { maker: maker.name }));
  }
  const entries = listSeriesEntries(db, collectionId, seriesId).filter((e) => e.deletedAt === null);
  if (!entries.length) reasons.push(msg('series.catalogNoPlaces'));
  const ids = [...new Set(entries.flatMap((e) => e.productIds))];
  const byId = new Map(
    ids.length
      ? db
          .select({
            id: products.id,
            name: products.name,
            source: products.source,
            communityId: products.communityId,
            sendState: products.catalogSendState,
          })
          .from(products)
          .where(and(eq(products.collectionId, collectionId), inArray(products.id, ids), isNull(products.deletedAt)))
          .all()
          .map((p) => [p.id, p])
      : [],
  );
  const unlinked: UnlinkedCar[] = [];
  // Approval matches places back by the position they were sent with, so each goes with its own:
  // places sharing one (14 and 14A both sort at 14) go one after the other, in the same order.
  // Past the catalog's top position (1,000,000) they're numbered 1, 2, 3... instead, in order.
  let last = Number.NEGATIVE_INFINITY;
  const unique = entries.map((e) => {
    last = Math.max(e.position, last + 1);
    return last;
  });
  const positions = last > MAX_POSITION ? entries.map((_, i) => i + 1) : unique;
  const places: SeriesSendPlace[] = entries.map((e, i) => {
    const position = positions[i] as number;
    const linked: string[] = [];
    for (const id of e.productIds) {
      const p = byId.get(id);
      if (!p) continue;
      if (p.source === 'community' && p.communityId) linked.push(p.communityId);
      else unlinked.push({ place: entryName(e), productId: p.id, name: p.name, waiting: p.sendState === 'submitted' });
    }
    return {
      number: e.number,
      label: e.label,
      kind: e.kind,
      note: e.note,
      position,
      productIds: [...new Set(linked)],
    };
  });
  return {
    send:
      reasons.length || !makerKey
        ? null
        : { kind: 'create', manufacturerKey: makerKey, name: s.name, entries: places, sourceNote },
    entryIds: entries.map((e) => e.id),
    unlinked,
    reasons,
  };
}

/**
 * The cars in this series' live places that were sent to the catalog and wait for its answer (with
 * the new pieces sent with them), so checking the series can take those answers in first: a car
 * approved in the catalog is linked only once RailTally hears so, and only then goes with its place.
 */
export function seriesWaitingCars(
  db: Db,
  collectionId: string,
  seriesId: string,
): { productId: string; submissionId: string }[] {
  seriesRow(db, collectionId, seriesId);
  const ids = [
    ...new Set(
      listSeriesEntries(db, collectionId, seriesId)
        .filter((e) => e.deletedAt === null)
        .flatMap((e) => e.productIds),
    ),
  ];
  if (!ids.length) return [];
  const live = db
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.collectionId, collectionId), inArray(products.id, ids), isNull(products.deletedAt)))
    .all()
    .map((p) => p.id);
  const out = new Map<string, { productId: string; submissionId: string }>();
  for (const id of live) for (const w of waitingSubmissions(db, collectionId, id)) out.set(w.productId, w);
  return [...out.values()];
}

/** Send state isn't the series' own facts: changing it doesn't bump its version. */
function setSendState(
  db: Db,
  ctx: Context,
  before: SeriesRow,
  state: SendState,
  now: number,
  extra: Partial<typeof series.$inferInsert> = {},
): void {
  db.update(series)
    .set({ catalogSendState: state, catalogSendStateAt: now, ...extra })
    .where(eq(series.id, before.id))
    .run();
  writeAudit(db, {
    collectionId: ctx.collectionId,
    actor: ctx.actor,
    action: 'update',
    targetType: 'series',
    targetId: before.id,
    changes: { catalogSendState: [before.catalogSendState, state] },
  });
}

/** For the other series modules (updates, corrections): the same rule, send state never bumps `version`. */
export const setSeriesSendState = setSendState;

/** After the catalog took the send: waiting for review, with a copy of what went. */
export function markSeriesSent(
  db: Db,
  ctx: Context,
  seriesId: string,
  preview: SeriesSendPreview,
  submissionId: string,
  now = Date.now(),
): void {
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    const before = seriesRow(t, ctx.collectionId, seriesId);
    setSendState(t, ctx, before, 'submitted', now, {
      catalogSubmissionId: submissionId,
      catalogSent: { send: preview.send, entryIds: preview.entryIds } as never,
      catalogReviewNote: null,
      catalogOffers: null,
    });
  });
}

/** When the install's key is forgotten, waiting series sends can't be checked any more. */
export function forgetSeriesSubmissions(db: Db, actor: Context['actor'], now = Date.now()): number {
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const waiting = t.select().from(series).where(eq(series.catalogSendState, 'submitted')).all();
    for (const s of waiting)
      setSendState(t, { collectionId: s.collectionId, actor }, s, 'none', now, {
        catalogSubmissionId: null,
        catalogReviewNote: null,
      });
    return waiting.length;
  });
}

// --- The answer from review ---------------------------------------------------------------------

const PublishedEntry = z.object({
  id: z.string().min(1).max(60),
  position: z.number().int(),
  number: z.string().max(20).nullable(),
  label: z.string().max(120),
  kind: z.enum(['regular', 'special']),
  note: z.string().max(200).nullable(),
  productIds: z.array(z.string().max(60)).max(20),
});
export const PublishedSeriesInput = z.object({
  id: z.string().min(1).max(60),
  revision: z.number().int().positive(),
  name: z.string().max(120),
  licence: z.string().max(20),
  credits: z.array(z.string().max(200)).max(10),
  entries: z.array(PublishedEntry).max(500),
});
export const SeriesStatusInput = z.object({
  id: z.string().min(1).max(60),
  status: z.enum(['pending', 'approved', 'rejected', 'superseded']),
  reviewNote: z.string().max(1000).nullable(),
  publishedId: z.string().max(60).nullable(),
  publishedRevision: z.number().int().positive().nullable(),
  published: PublishedSeriesInput.nullable(),
  corrected: z.record(z.string(), z.unknown()).nullable(),
  withdrawn: z.boolean(),
});
export type SeriesStatus = z.infer<typeof SeriesStatusInput>;

export type SeriesStatusOutcome = 'pending' | 'superseded' | 'rejected' | 'linked' | 'withdrawn' | 'ignored';

export const SERIES_OFFER_FIELDS = ['number', 'label', 'kind', 'note'] as const;
const OFFER_FIELDS = SERIES_OFFER_FIELDS;
type OfferField = (typeof OFFER_FIELDS)[number];
type Published = z.infer<typeof PublishedSeriesInput>;

/** What a series keeps of the catalog in `catalog_sent` (every field optional: older rows have less). */
export interface SeriesCatalogRecord {
  /** The catalog's series as last seen (after copy, link, approval or an update check). */
  published?: Published;
  /** What went in the last send, and the local places it was made from. */
  send?: { kind: 'create' | 'update'; entries?: { position?: number; entryId?: string }[] } & Record<string, unknown>;
  entryIds?: string[];
  /** A correction's new places (local ids, in send order), matched after approval. */
  newEntryIds?: string[];
  /** Corrections the person chose not to suggest. */
  dismissed?: string[];
}
export const seriesRecord = (row: { catalogSent: unknown }): SeriesCatalogRecord =>
  (row.catalogSent as SeriesCatalogRecord | null) ?? {};

/**
 * A correction approved: the new snapshot is taken, the correction's new places are matched to
 * the catalog's (by number, else name), and only what the catalog now has differently from both
 * what you have and what it had before is offered (so a difference you kept isn't asked again).
 */
function takeCorrectionApproval(t: Db, ctx: Context, before: SeriesRow, status: SeriesStatus, now: number): void {
  const published = status.published as Published;
  const record = seriesRecord(before);
  const old = record.published;
  const oldIds = new Set(old?.entries.map((e) => e.id) ?? []);
  // A new place trashed while the correction waited is linked too: restored, it's the catalog's
  // place, and while trashed it can be suggested for removal (Codex Y3). Offers are for live ones.
  const all = listSeriesEntries(t, ctx.collectionId, before.id, { includeTrashed: true });
  const local = all.filter((e) => e.deletedAt === null);
  const linked = new Set(all.map((e) => e.communityEntryId).filter(Boolean));
  // The new places went first in the send, in newEntryIds' order, each with its own position
  // (sends from before that had none: matched by number or name only).
  const sentNew = (record.send?.entries ?? []).filter((x) => !x.entryId);
  (record.newEntryIds ?? []).forEach((id, i) => {
    const e = all.find((x) => x.id === id);
    if (!e || e.communityEntryId) return;
    const open = published.entries.filter((x) => !linked.has(x.id) && !oldIds.has(x.id));
    const position = sentNew[i]?.position;
    // A reviewer may change a new place's number or name, never its position.
    const match =
      (typeof position === 'number' ? open.find((x) => x.position === position) : undefined) ??
      open.find((x) => e.numberNorm && normalizeSeriesNumber(x.number) === e.numberNorm) ??
      open.find((x) => !x.number && !e.numberNorm && x.label === e.label);
    if (!match) return;
    t.update(seriesEntries).set({ communityEntryId: match.id }).where(eq(seriesEntries.id, e.id)).run();
    e.communityEntryId = match.id;
    linked.add(match.id);
  });
  // Offers still waiting for Apply / Keep mine stay (as a check for updates keeps them), unless
  // the approved revision now agrees with what the series has. A field change approved in your
  // correction never comes back as an offer.
  const theirs = new Map(published.entries.map((x) => [x.id, x]));
  const was = new Map(old?.entries.map((x) => [x.id, x]) ?? []);
  const localById = new Map(local.map((e) => [e.id, e]));
  const offers: string[] = (before.catalogOffers ?? []).filter((key) => {
    if (key === 'name') return published.name !== before.name;
    if (key.startsWith('add:')) return theirs.has(key.slice(4));
    if (key.startsWith('remove:')) {
      const e = localById.get(key.slice(7));
      return !!e && !(e.communityEntryId && theirs.has(e.communityEntryId));
    }
    const [entryId, field] = key.split(':') as [string, OfferField];
    const e = localById.get(entryId);
    const p = e?.communityEntryId ? theirs.get(e.communityEntryId) : undefined;
    return !!e && !!p && OFFER_FIELDS.includes(field) && (e[field] ?? null) !== (p[field] ?? null);
  });
  const offer = (key: string) => {
    if (!offers.includes(key)) offers.push(key);
  };
  if (published.name !== before.name && published.name !== old?.name) offer('name');
  for (const e of local) {
    const p = e.communityEntryId ? theirs.get(e.communityEntryId) : undefined;
    if (!p) continue;
    const o = was.get(p.id);
    for (const f of OFFER_FIELDS)
      if ((e[f] ?? null) !== (p[f] ?? null) && (!o || (o[f] ?? null) !== (p[f] ?? null))) offer(`${e.id}:${f}`);
  }
  setSendState(t, ctx, before, 'approved', now, {
    communityId: published.id,
    communityRevision: published.revision,
    communityLicence: published.licence,
    communityCredit: published.credits[0] ?? before.communityCredit,
    catalogReviewNote: status.reviewNote,
    catalogSent: { published, dismissed: record.dismissed } as never,
    catalogOffers: offers.length ? offers : null,
  });
}

/**
 * Takes a review's answer into the series that was sent. Only a series still waiting for that
 * submission changes. Approved: the series and each place are linked to the catalog's (places
 * are matched by the position they were sent with, which review never changes), and every name,
 * number, kind or note the catalog has differently is offered as Apply / Keep mine.
 */
export function recordSeriesStatus(
  db: Db,
  ctx: Context,
  seriesId: string,
  status: SeriesStatus,
  now = Date.now(),
): SeriesStatusOutcome {
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const before = seriesRow(t, ctx.collectionId, seriesId);
    if (before.catalogSendState !== 'submitted' || before.catalogSubmissionId !== status.id) return 'ignored';
    if (status.status === 'pending') return 'pending';
    if (status.status === 'superseded') {
      setSendState(t, ctx, before, 'none', now, { catalogSubmissionId: null });
      return 'superseded';
    }
    if (status.status === 'rejected') {
      setSendState(t, ctx, before, 'rejected', now, { catalogReviewNote: status.reviewNote });
      return 'rejected';
    }
    const published = status.published;
    if (status.withdrawn || !published) {
      setSendState(t, ctx, before, 'none', now, { catalogSubmissionId: null, catalogReviewNote: status.reviewNote });
      return 'withdrawn';
    }
    if (seriesRecord(before).send?.kind === 'update') {
      takeCorrectionApproval(t, ctx, before, status, now);
      return 'linked';
    }
    const sent = before.catalogSent as { send?: SeriesSend; entryIds?: string[] } | null;
    const sentEntries = sent?.send?.entries ?? [];
    const sentIds = sent?.entryIds ?? [];
    // A position the catalog has twice can't say which place is which: those stay unlinked.
    const seen = new Map<number, number>();
    for (const e of published.entries) seen.set(e.position, (seen.get(e.position) ?? 0) + 1);
    const byPosition = new Map(published.entries.filter((e) => seen.get(e.position) === 1).map((e) => [e.position, e]));
    const offers: string[] = [];
    if (published.name !== before.name) offers.push('name');
    sentEntries.forEach((p, i) => {
      const entryId = sentIds[i];
      const theirs = byPosition.get(p.position);
      if (!entryId || !theirs) return;
      const mine = t.select().from(seriesEntries).where(eq(seriesEntries.id, entryId)).get();
      if (!mine || mine.deletedAt !== null) return;
      t.update(seriesEntries).set({ communityEntryId: theirs.id }).where(eq(seriesEntries.id, entryId)).run();
      for (const f of OFFER_FIELDS) if ((mine[f] ?? null) !== (theirs[f] ?? null)) offers.push(`${entryId}:${f}`);
    });
    setSendState(t, ctx, before, 'approved', now, {
      communityId: published.id,
      communityRevision: published.revision,
      communityLicence: published.licence,
      communityCredit: published.credits[0] ?? null,
      catalogReviewNote: status.reviewNote,
      catalogSent: { ...(sent ?? {}), published } as never,
      catalogOffers: offers.length ? offers : null,
    });
    return 'linked';
  });
}

// --- Apply / Keep mine --------------------------------------------------------------------------

export interface SeriesOffer {
  /** `name`, or `<entry id>:<field>`. */
  key: string;
  /** `add`: a place the catalog has and you don't; `remove`: a place the catalog took out. */
  field: 'name' | OfferField | 'add' | 'remove';
  /** The place, as it reads now ("#14 Ohio"); null for the series' name. */
  place: string | null;
  mine: string | null;
  catalog: string | null;
}

/** What waits for Apply / Keep mine on a series. */
export function seriesOffers(db: Db, collectionId: string, seriesId: string): SeriesOffer[] {
  const s = seriesRow(db, collectionId, seriesId);
  const published = (s.catalogSent as { published?: z.infer<typeof PublishedSeriesInput> } | null)?.published;
  if (!s.catalogOffers?.length || !published) return [];
  const entries = new Map(listSeriesEntries(db, collectionId, seriesId).map((e) => [e.id, e]));
  const theirs = new Map(published.entries.map((e) => [e.id, e]));
  return s.catalogOffers.flatMap((key): SeriesOffer[] => {
    if (key === 'name') return [{ key, field: 'name', place: null, mine: s.name, catalog: published.name }];
    if (key.startsWith('add:')) {
      const t = theirs.get(key.slice(4));
      const have = [...entries.values()].some((e) => e.deletedAt === null && e.communityEntryId === t?.id);
      return t && !have ? [{ key, field: 'add', place: entryName(t), mine: null, catalog: entryName(t) }] : [];
    }
    if (key.startsWith('remove:')) {
      const e = entries.get(key.slice(7));
      return e && e.deletedAt === null
        ? [{ key, field: 'remove', place: entryName(e), mine: entryName(e), catalog: null }]
        : [];
    }
    const [entryId, field] = key.split(':') as [string, OfferField];
    const e = entries.get(entryId);
    const t = e?.communityEntryId ? theirs.get(e.communityEntryId) : undefined;
    if (!e || !t || !OFFER_FIELDS.includes(field)) return [];
    return [{ key, field, place: entryName(e), mine: e[field] ?? null, catalog: t[field] ?? null }];
  });
}

/** Apply takes the catalog's value; Keep mine leaves yours. Either way the offer goes. */
export function answerSeriesOffer(db: Db, ctx: Context, seriesId: string, key: string, choice: 'apply' | 'keep'): void {
  const offer = seriesOffers(db, ctx.collectionId, seriesId).find((o) => o.key === key);
  if (!offer) throw new CoreError('validation_failed', msg('series.catalogNoOffer'));
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    if (choice === 'apply') {
      if (offer.field === 'name') {
        const s = seriesRow(t, ctx.collectionId, seriesId);
        updateReference(t, { ...ctx }, 'series', seriesId, { name: offer.catalog, version: s.version });
      } else if (offer.field === 'add') {
        const s = seriesRow(t, ctx.collectionId, seriesId);
        const p = seriesRecord(s).published?.entries.find((x) => x.id === key.slice(4));
        if (!p) throw new CoreError('validation_failed', msg('series.catalogNoOffer'));
        const entry = createSeriesEntry(t, ctx, seriesId, {
          number: p.number,
          label: p.label,
          kind: p.kind,
          note: p.note,
        });
        t.update(seriesEntries).set({ communityEntryId: p.id }).where(eq(seriesEntries.id, entry.id)).run();
        const copies = p.productIds.length
          ? t
              .select({ id: products.id })
              .from(products)
              .where(
                and(
                  eq(products.collectionId, ctx.collectionId),
                  inArray(products.communityId, p.productIds),
                  isNull(products.deletedAt),
                ),
              )
              .all()
          : [];
        for (const c of copies) {
          const inSeries = t
            .select({ id: seriesEntryProducts.id })
            .from(seriesEntryProducts)
            .where(and(eq(seriesEntryProducts.seriesId, seriesId), eq(seriesEntryProducts.productId, c.id)))
            .get();
          if (!inSeries) linkSeriesProduct(t, ctx, entry.id, c.id);
        }
      } else if (offer.field === 'remove') {
        deleteSeriesEntry(t, ctx, key.slice(7));
      } else {
        const entryId = key.split(':')[0] as string;
        const e = t.select().from(seriesEntries).where(eq(seriesEntries.id, entryId)).get();
        if (!e) throw new CoreError('validation_failed', msg('series.catalogNoOffer'));
        updateSeriesEntry(t, ctx, entryId, { [offer.field]: offer.catalog, version: e.version });
      }
    }
    const now = seriesRow(t, ctx.collectionId, seriesId);
    const left = (now.catalogOffers ?? []).filter((k) => k !== key);
    // Keeping a place the catalog took out: it's yours now, and not suggested back as new.
    const record = seriesRecord(now);
    const kept = offer.field === 'remove' && choice === 'keep';
    if (kept)
      t.update(seriesEntries)
        .set({ communityEntryId: null })
        .where(eq(seriesEntries.id, key.slice(7)))
        .run();
    t.update(series)
      .set({
        catalogOffers: left.length ? left : null,
        ...(kept
          ? {
              catalogSent: {
                ...record,
                dismissed: [...new Set([...(record.dismissed ?? []), `new:${key.slice(7)}`])],
              } as never,
            }
          : {}),
      })
      .where(eq(series.id, seriesId))
      .run();
  });
}

// --- The series' catalog card -------------------------------------------------------------------

export interface SeriesCatalogCard {
  state: SendState;
  stateAt: number | null;
  reviewNote: string | null;
  submissionId: string | null;
  communityId: string | null;
  licence: string | null;
  credit: string | null;
  preview: SeriesSendPreview;
  offers: SeriesOffer[];
}

export function seriesCatalogCard(db: Db, collectionId: string, seriesId: string): SeriesCatalogCard {
  const s = seriesRow(db, collectionId, seriesId);
  return {
    state: s.catalogSendState,
    stateAt: s.catalogSendStateAt,
    reviewNote: s.catalogReviewNote,
    submissionId: s.catalogSendState === 'submitted' ? s.catalogSubmissionId : null,
    communityId: s.communityId,
    licence: s.communityLicence,
    credit: s.communityCredit,
    preview: seriesSendPreview(db, collectionId, seriesId),
    offers: seriesOffers(db, collectionId, seriesId),
  };
}
