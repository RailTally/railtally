// Copying a series from the community catalog, linking one you already have to the catalog's
// copy, and putting cars copied later into their places (SR6c, docs/community-catalog.md §6.7).
//
// The catalog's series as last seen is kept in `series.catalog_sent.published`, the same place
// an approved send keeps it, so Apply / Keep mine, later placing and update checks all read one
// snapshot. Copying adds no catalog entries for cars the collection doesn't have (decided
// 2026-12-14): those places show as Missing until the car is copied.

import type { Db } from '@railtally/db';
import { series, seriesEntries, seriesEntryProducts } from '@railtally/db/schema';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';
import { normalizeName } from '../normalize.ts';
import { findCommunityProduct } from '../products/community.ts';
import { createReference, getReference, listReference } from '../reference/service.ts';
import { parseInput } from '../validation.ts';
import { PublishedSeriesInput } from './catalog.ts';
import {
  createSeriesEntry,
  linkSeriesProduct,
  listSeriesEntries,
  normalizeSeriesNumber,
  seriesLabelKey,
} from './service.ts';

/** A series as the catalog's lookups answer it (`GET /api/v1/series/:id`). */
export const CatalogSeriesInput = PublishedSeriesInput.extend({
  manufacturerKey: z.string().max(120),
  description: z.string().max(4000).nullable().default(null),
  removedEntryIds: z.array(z.string().max(60)).max(500).default([]),
});
export type CatalogSeries = z.infer<typeof CatalogSeriesInput>;

type Published = z.infer<typeof PublishedSeriesInput>;
type SeriesRow = typeof series.$inferSelect;

/** The collection's live series linked to this catalog series, if any. */
export function findCopiedSeries(db: Db, collectionId: string, communityId: string): SeriesRow | null {
  return (
    db
      .select()
      .from(series)
      .where(
        and(
          eq(series.collectionId, collectionId),
          eq(series.communityId, communityId),
          isNull(series.deletedAt),
          isNull(series.mergedIntoId),
        ),
      )
      .get() ?? null
  );
}

/** A live series of the collection with this name (any maker), if any. */
function seriesNamed(db: Db, collectionId: string, name: string): SeriesRow | null {
  const norm = normalizeName(name);
  return (
    db
      .select()
      .from(series)
      .where(
        and(
          eq(series.collectionId, collectionId),
          eq(series.nameNorm, norm ?? ''),
          isNull(series.deletedAt),
          isNull(series.mergedIntoId),
        ),
      )
      .get() ?? null
  );
}

/** How a catalog series stands in this collection, for a search result. */
export interface CatalogSeriesHere {
  /** The collection's copy (or linked series). */
  copiedAs: string | null;
  /** A series of the collection's own with the same name, not linked: offer Link there instead. */
  sameNameAs: string | null;
  /** Catalog cars in the series that the collection has copied. */
  carsHere: number;
}

export function catalogSeriesHere(db: Db, collectionId: string, input: unknown): CatalogSeriesHere {
  const c = parseInput(CatalogSeriesInput, input);
  const copied = findCopiedSeries(db, collectionId, c.id);
  const named = copied ? null : seriesNamed(db, collectionId, c.name);
  const cars = c.entries.flatMap((e) => e.productIds).filter((id) => findCommunityProduct(db, collectionId, id));
  return { copiedAs: copied?.id ?? null, sameNameAs: named?.id ?? null, carsHere: cars.length };
}

const linkedProduct = (db: Db, seriesId: string, productId: string) =>
  db
    .select({ id: seriesEntryProducts.id })
    .from(seriesEntryProducts)
    .where(and(eq(seriesEntryProducts.seriesId, seriesId), eq(seriesEntryProducts.productId, productId)))
    .get();

/** The catalog entry is in a place of the series already (one in the trash too). */
export const seriesHasProduct = (db: Db, seriesId: string, productId: string): boolean =>
  linkedProduct(db, seriesId, productId) !== undefined;

/** Puts the collection's copies of a catalog place's cars into the local place (ones not in the series yet). */
function linkCopiedCars(db: Db, ctx: Context, seriesId: string, entryId: string, catalogProductIds: string[]): void {
  for (const communityId of catalogProductIds) {
    const productId = findCommunityProduct(db, ctx.collectionId, communityId);
    if (productId && !linkedProduct(db, seriesId, productId)) linkSeriesProduct(db, ctx, entryId, productId);
  }
}

function makerIdFor(db: Db, collectionId: string, key: string): string | null {
  return (
    listReference(db, collectionId, 'manufacturer', { includeHidden: true }).find((m) => m.globalKey === key)?.id ??
    null
  );
}

const snapshotOf = (c: CatalogSeries): Published => parseInput(PublishedSeriesInput, c);

/** Copy: a new series of the collection with a place per catalog place, linked to it. Returns its id. */
export function copyCatalogSeries(db: Db, ctx: Context, input: unknown, now = Date.now()): string {
  const c = parseInput(CatalogSeriesInput, input);
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const copied = findCopiedSeries(t, ctx.collectionId, c.id);
    if (copied) throw new CoreError('name_taken', msg('series.catalogCopiedAlready', { name: copied.name }));
    const named = seriesNamed(t, ctx.collectionId, c.name);
    if (named) throw new CoreError('name_taken', msg('series.catalogSameName', { name: named.name }));
    const created = createReference(
      t,
      ctx,
      'series',
      {
        name: c.name,
        manufacturerId: makerIdFor(t, ctx.collectionId, c.manufacturerKey),
        description: c.description,
      },
      { origin: 'community' },
    );
    t.update(series)
      .set({
        communityId: c.id,
        communityRevision: c.revision,
        communityLicence: c.licence,
        communityCredit: c.credits[0] ?? null,
        catalogSendStateAt: now,
        catalogSent: { published: snapshotOf(c) } as never,
      })
      .where(eq(series.id, created.id))
      .run();
    for (const e of [...c.entries].sort((a, b) => a.position - b.position)) {
      const entry = createSeriesEntry(t, ctx, created.id, {
        number: e.number,
        label: e.label,
        kind: e.kind,
        note: e.note,
      });
      t.update(seriesEntries).set({ communityEntryId: e.id }).where(eq(seriesEntries.id, entry.id)).run();
      linkCopiedCars(t, ctx, created.id, entry.id, e.productIds);
    }
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'series',
      targetId: created.id,
      changes: { communityId: [null, c.id] },
    });
    return created.id;
  });
}

const OFFER_FIELDS = ['number', 'label', 'kind', 'note'] as const;

/**
 * Link to the catalog's copy: a series of the collection's own becomes linked to a catalog
 * series. Places are matched by number, then unnumbered ones by name; the catalog's places this
 * series lacks are added (as Missing, unless the collection has their cars), places only this
 * series has stay its own. Every difference is offered once as Apply / Keep mine.
 */
export function linkSeriesToCatalog(db: Db, ctx: Context, seriesId: string, input: unknown, now = Date.now()): void {
  const c = parseInput(CatalogSeriesInput, input);
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    const s = getReference(t, ctx.collectionId, 'series', seriesId) as unknown as SeriesRow;
    if (s.deletedAt !== null || s.mergedIntoId !== null) throw new CoreError('not_found', msg('series.seriesGone'));
    if (s.communityId) throw new CoreError('validation_failed', msg('series.catalogAlreadyLinked'));
    // A send waiting for review would link it again when answered: wait for the answer first.
    if (s.catalogSendState === 'submitted') throw new CoreError('validation_failed', msg('series.catalogWaiting'));
    const other = findCopiedSeries(t, ctx.collectionId, c.id);
    if (other) throw new CoreError('name_taken', msg('series.catalogCopiedAlready', { name: other.name }));

    const mine = listSeriesEntries(t, ctx.collectionId, seriesId).filter((e) => e.deletedAt === null);
    const byNumber = new Map(mine.filter((e) => e.numberNorm).map((e) => [e.numberNorm as string, e]));
    const unnumbered = mine.filter((e) => !e.numberNorm);
    const taken = new Set<string>();
    const offers: string[] = [];
    if (c.name !== s.name) offers.push('name');
    for (const theirs of [...c.entries].sort((a, b) => a.position - b.position)) {
      const norm = normalizeSeriesNumber(theirs.number);
      let match = norm ? byNumber.get(norm) : undefined;
      if (!match && !norm)
        match = unnumbered.find((e) => !taken.has(e.id) && seriesLabelKey(e.label) === seriesLabelKey(theirs.label));
      if (match && taken.has(match.id)) match = undefined;
      let entryId: string;
      if (match) {
        entryId = match.id;
        for (const f of OFFER_FIELDS) if ((match[f] ?? null) !== (theirs[f] ?? null)) offers.push(`${match.id}:${f}`);
      } else {
        entryId = createSeriesEntry(t, ctx, seriesId, {
          number: theirs.number,
          label: theirs.label,
          kind: theirs.kind,
          note: theirs.note,
        }).id;
      }
      taken.add(entryId);
      t.update(seriesEntries).set({ communityEntryId: theirs.id }).where(eq(seriesEntries.id, entryId)).run();
      linkCopiedCars(t, ctx, seriesId, entryId, theirs.productIds);
    }
    t.update(series)
      .set({
        communityId: c.id,
        communityRevision: c.revision,
        communityLicence: c.licence,
        communityCredit: c.credits[0] ?? null,
        // An earlier send's answer (a rejection, its note) no longer applies once linked.
        catalogSendState: 'none',
        catalogSubmissionId: null,
        catalogReviewNote: null,
        catalogSendStateAt: now,
        catalogSent: { published: snapshotOf(c) } as never,
        catalogOffers: offers.length ? offers : null,
      })
      .where(eq(series.id, seriesId))
      .run();
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'series',
      targetId: seriesId,
      changes: { communityId: [null, c.id] },
    });
  });
}

/**
 * A product just copied from (or linked to) the catalog: put it in its place in every linked
 * series whose catalog copy lists it there, without asking, since it's the catalog's own fact.
 * A series that already has the car somewhere, or whose place is in the trash, is left alone.
 */
export function placeInLinkedSeries(db: Db, ctx: Context, productId: string, communityProductId: string): number {
  const linked = db
    .select()
    .from(series)
    .where(
      and(
        eq(series.collectionId, ctx.collectionId),
        isNotNull(series.communityId),
        isNull(series.deletedAt),
        isNull(series.mergedIntoId),
      ),
    )
    .all();
  let placed = 0;
  for (const s of linked) {
    const published = (s.catalogSent as { published?: Published } | null)?.published;
    const theirs = published?.entries.find((e) => e.productIds.includes(communityProductId));
    if (!theirs || linkedProduct(db, s.id, productId)) continue;
    const entry = db
      .select({ id: seriesEntries.id })
      .from(seriesEntries)
      .where(
        and(
          eq(seriesEntries.seriesId, s.id),
          eq(seriesEntries.communityEntryId, theirs.id),
          isNull(seriesEntries.deletedAt),
        ),
      )
      .get();
    if (!entry) continue;
    linkSeriesProduct(db, ctx, entry.id, productId);
    placed++;
  }
  return placed;
}
