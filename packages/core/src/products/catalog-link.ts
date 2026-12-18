// Linking a product to the community catalog, and the facts that wait for Apply / Keep mine
// (docs/community-catalog.md §6.2, D4 S4, 2026-12-12). Nothing here calls the network: the server
// asks the catalog and passes its answers in.
//
// Two ways a product the collection made itself becomes the catalog's copy:
//  - **Link to the catalog's copy**: the catalog already has the product. Every fact that differs
//    is kept as the person's (`local_overrides`) and offered once: use the catalog's, or keep mine.
//  - **Approved**: what was sent was approved. The product links to the approved snapshot (its
//    licence and credits, never assumed CC0). What was sent, what the product holds now and what
//    was published are compared per fact: a fact the reviewer changed is offered as Apply / Keep
//    mine; a fact the person changed after sending stays theirs (an override, offered later as a
//    correction). Nothing in the collection changes without the person's say-so.
// Browser-safe: no Node imports.

import type { Db } from '@railtally/db';
import { items, productContents, products } from '@railtally/db/schema';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';
import { sqlTableName } from '../reference/foreign-keys.ts';
import { kindDef, type ReferenceKind } from '../reference/registry.ts';
import { listReference } from '../reference/service.ts';
import { currentSeedKey } from '../seed/retired.ts';
import { placeInLinkedSeries } from '../series/copy.ts';
import { parseInput } from '../validation.ts';
import { correctionsOffered } from './catalog-correct.ts';
import {
  type CatalogFacts,
  compareAfterApproval,
  FACT_FIELDS,
  type FactField,
  factsFromCatalogProduct,
  factValue,
  isFactField,
  KEY_FIELDS,
  type KeyField,
  sameFact,
} from './catalog-facts.ts';
import {
  canSendToCatalog,
  freshCatalogLookup,
  recordCatalogLookup,
  type SendCheck,
  type SentRecord,
  type SuggestedCorrection,
  setSendState,
} from './catalog-send.ts';
import { CatalogProductInput } from './community.ts';
import { productFacts, productRow, trackOverridesOf, withRoadMark } from './product-facts.ts';
import { addIdentifier, updateProduct } from './service.ts';

type ProductRow = typeof products.$inferSelect;

// --- Linking ----------------------------------------------------------------------------

/**
 * Makes a product the collection made itself into the catalog's copy of `catalogProduct`. `sent`
 * and `corrected` come with an approval: then only what the reviewer changed is offered. Without
 * them (Link to the catalog's copy), every fact that differs is offered.
 */
export function linkToCatalogProduct(
  db: Db,
  ctx: Context,
  productId: string,
  catalogProduct: unknown,
  approval: { sent: SentRecord | null; corrected: string[]; reviewNote: string | null } | null = null,
  now = Date.now(),
): void {
  takeCatalogCopy(db, ctx, productId, catalogProduct, approval, null, now);
}

/**
 * A product copied from the catalog whose catalog product was merged into another (the catalog
 * refused a correction with `replacedBy`): it now points to the one that replaced it, and every
 * fact that differs is offered, like Link (docs/community-catalog.md §6.5, D4 S5).
 */
export function followReplacement(
  db: Db,
  ctx: Context,
  productId: string,
  replacedId: string,
  replacement: unknown,
  now = Date.now(),
): void {
  takeCatalogCopy(db, ctx, productId, replacement, null, replacedId, now);
}

type Approval = { sent: SentRecord | null; corrected: string[]; reviewNote: string | null };

/**
 * The catalog's copy taken into a product: a product of the collection's own (Link, an approved
 * send), a copy whose correction was approved, or a copy whose catalog product was replaced.
 */
function takeCatalogCopy(
  db: Db,
  ctx: Context,
  productId: string,
  catalogProduct: unknown,
  approval: Approval | null,
  replacing: string | null,
  now: number,
): void {
  const c = parseInput(CatalogProductInput, catalogProduct);
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    const before = productRow(t, ctx.collectionId, productId);
    if (before.deletedAt !== null) throw new CoreError('validation_failed', msg('catalogLink.inTrash'));
    // A copy takes a new catalog copy only from its correction's approval, or from the product
    // that replaced the one it points to.
    const allowed =
      before.source === 'local'
        ? replacing === null
        : approval !== null || (replacing !== null && before.communityId === replacing);
    if (!allowed) throw new CoreError('validation_failed', msg('catalogLink.alreadyLinked'));
    const published = factsFromCatalogProduct(c);
    const { facts: mine, keep: withheld } = privateRoadFields(t, ctx.collectionId, before);
    // A blank mark reads as its road's own on every side (W41); what is kept is as published.
    const asRoads = (f: CatalogFacts) => withRoadMark(t, ctx.collectionId, before, f);
    const publishedMarked = asRoads(published);
    const differs = FACT_FIELDS.filter((f) => !sameFact(mine, publishedMarked, f));
    // A private road's name, mark and paint read as empty here and were never sent: the catalog's
    // values are never offered for them (Apply would swap the private road out; review D2).
    const offers = (
      approval
        ? approval.sent
          ? compareAfterApproval(asRoads(approval.sent), mine, publishedMarked, approval.corrected)
              .filter((x) => x.outcome === 'reviewer_changed' || x.outcome === 'both_changed')
              .map((x) => x.field)
          : differs
        : differs
    ).filter((f) => !withheld.includes(f));
    t.update(products)
      .set({
        source: 'community',
        // A fact of the product changed (where it comes from): an edit form opened before is stale.
        version: before.version + 1,
        communityId: c.id,
        communityRevision: c.revision,
        communityLicence: c.licence,
        communityCredit: c.credit,
        communityFacts: { ...published },
        // Every fact that differs stays the person's until they take the catalog's.
        localOverrides: [...differs].sort(),
        catalogOffers: offers.length > 0 ? offers : null,
        catalogLookup: null,
        catalogLookupAt: null,
        ...(approval ? { catalogReviewNote: approval.reviewNote } : {}),
      })
      .where(eq(products.id, productId))
      .run();
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'products',
      targetId: productId,
      changes: {
        source: [before.source, 'community'],
        communityId: [before.communityId, c.id],
        communityRevision: [before.communityRevision, c.revision],
        localOverrides: [before.localOverrides, differs],
      },
    });
    const after = productRow(t, ctx.collectionId, productId);
    setSendState(t, ctx, after, approval ? 'approved' : 'none', now);
    // Now a catalog car: a linked series that lists it gets it in its place (SR6c).
    placeInLinkedSeries(t, ctx, productId, c.id);
  });
}

// --- After review -----------------------------------------------------------------------

/** One submission's status, as `GET /api/v1/submissions/:id` answers it (§7.1). */
export const SubmissionStatusInput = z.object({
  id: z.string().min(1).max(60),
  status: z.enum(['pending', 'approved', 'rejected', 'superseded']),
  reviewNote: z.string().max(1000).nullable(),
  publishedId: z.string().max(60).nullable(),
  publishedRevision: z.number().int().positive().nullable(),
  published: z.unknown().nullable(),
  corrected: z.record(z.string(), z.unknown()).nullable(),
  waitingForListEntry: z.boolean(),
  withdrawn: z.boolean(),
});

export type StatusOutcome =
  | 'pending'
  | 'superseded'
  | 'waiting_for_list_entry'
  | 'rejected'
  | 'linked'
  | 'withdrawn'
  | 'ignored';

/**
 * Takes a submission's status into the product that was sent. Only a product still waiting for
 * that submission changes: an older answer, or one for a product sent again since, is ignored.
 */
export function recordSubmissionStatus(
  db: Db,
  ctx: Context,
  productId: string,
  answer: unknown,
  now = Date.now(),
): StatusOutcome {
  const s = parseInput(SubmissionStatusInput, answer);
  const p = productRow(db, ctx.collectionId, productId);
  // A product of the collection's own (a new product) or a copy (a correction).
  if (p.catalogSendState !== 'submitted' || p.catalogSubmissionId !== s.id) return 'ignored';
  if (p.deletedAt !== null) return 'ignored';
  if (s.status === 'pending') return 'pending';
  // A later send from this install's key replaced it (another collection's correction to the
  // same catalog product, or the same product sent again): this one will never be reviewed, so
  // the product can be sent or corrected again (Codex adversarial review of 0a9a55c).
  if (s.status === 'superseded') {
    // The state and its audit entry together (Codex review of 8827996).
    db.transaction((tx) =>
      setSendState(tx as unknown as Db, ctx, p, 'none', now, { catalogSubmissionId: null, catalogReviewNote: null }),
    );
    return 'superseded';
  }
  if (s.status === 'rejected') {
    db.transaction((tx) =>
      setSendState(tx as unknown as Db, ctx, p, 'rejected', now, { catalogReviewNote: s.reviewNote }),
    );
    return 'rejected';
  }
  // Approved, but the product (followed through its replacements) was withdrawn with no
  // replacement: no facts come with it, so the product stays as it is (the collection's own,
  // or a copy still pointing to the catalog product it had).
  if (s.withdrawn) {
    db.transaction((tx) =>
      setSendState(tx as unknown as Db, ctx, p, 'approved', now, { catalogReviewNote: s.reviewNote }),
    );
    return 'withdrawn';
  }
  if (s.waitingForListEntry || !s.published) return 'waiting_for_list_entry';
  linkToCatalogProduct(
    db,
    ctx,
    productId,
    s.published,
    {
      sent: (p.catalogSent as SentRecord | null) ?? null,
      corrected: Object.keys(s.corrected ?? {}),
      reviewNote: s.reviewNote,
    },
    now,
  );
  return 'linked';
}

/** The products whose submissions may have an answer: this one and the new pieces sent with it. */
export function waitingSubmissions(
  db: Db,
  collectionId: string,
  productId: string,
): { productId: string; submissionId: string }[] {
  const out: { productId: string; submissionId: string }[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id) || seen.size > 200) return;
    seen.add(id);
    const p = productRow(db, collectionId, id);
    if (p.catalogSendState === 'submitted' && p.catalogSubmissionId)
      out.push({ productId: id, submissionId: p.catalogSubmissionId });
    for (const child of childIds(db, id)) visit(child);
  };
  visit(productId);
  return out;
}

function childIds(db: Db, productId: string): string[] {
  return db
    .select({ id: productContents.childProductId })
    .from(productContents)
    .where(eq(productContents.parentProductId, productId))
    .all()
    .map((r) => r.id);
}

/**
 * The facts never offered from the catalog while the product's road name is kept private: the
 * road, and the mark and paint that go with it, whether or not the product has a value for them
 * (review D2, Codex review F3).
 */
function privateRoadFields(db: Db, collectionId: string, p: ProductRow): { facts: CatalogFacts; keep: string[] } {
  const { facts, privateRoad } = productFacts(db, collectionId, p);
  return { facts, keep: privateRoad ? ['roadNameKey', 'reportingMark', 'paintScheme'] : [] };
}

// --- Apply / Keep mine -------------------------------------------------------------------

/**
 * Answers one waiting fact: `apply` takes the catalog's value (the override goes), `keep` keeps
 * the person's (the override stays, so "Check for updates" never takes it for the catalog's).
 */
export function answerCatalogOffer(
  db: Db,
  ctx: Context,
  productId: string,
  field: string,
  choice: 'apply' | 'keep',
  /** For an offer that links a list entry: the entry and key the card showed (both must still hold). */
  link?: { entryId: string; key: string },
): void {
  if (!isFactField(field)) throw new CoreError('validation_failed', msg('catalogSend.notAFact'));
  const refusedPrivate = db.transaction((tx) => {
    const t = tx as unknown as Db;
    const p = productRow(t, ctx.collectionId, productId);
    const offers = p.catalogOffers ?? [];
    if (p.deletedAt !== null) throw new CoreError('validation_failed', msg('catalogLink.inTrash'));
    if (p.source !== 'community' || !offers.includes(field))
      throw new CoreError('validation_failed', msg('catalogLink.notOffered'));
    // Worked out again now: the road may have been made private since the offer was saved
    // (Codex review F3). Those offers are dropped, and Apply on one changes nothing.
    const { keep: withheld } = privateRoadFields(t, ctx.collectionId, p);
    const isPrivate = withheld.includes(field);
    const answered: string[] = choice === 'apply' && !isPrivate ? applyCatalogFact(t, ctx, p, field, link) : [field];
    const left = offers.filter((f) => !answered.includes(f) && !withheld.includes(f));
    t.update(products)
      .set({ catalogOffers: left.length > 0 ? left : null })
      .where(eq(products.id, productId))
      .run();
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'products',
      targetId: productId,
      changes: { catalogOffers: [offers, left] },
    });
    return choice === 'apply' && isPrivate;
  });
  if (refusedPrivate) throw new CoreError('validation_failed', msg('catalogLink.privateRoad'), { field });
}

type KeyColumn =
  | 'manufacturerId'
  | 'productLineId'
  | 'scaleId'
  | 'factoryRoadNameId'
  | 'carTypeId'
  | 'prototypeModelId'
  | 'trackSystemId';
const KEY_TARGETS: Record<KeyField, [KeyColumn, ReferenceKind]> = {
  manufacturerKey: ['manufacturerId', 'manufacturer'],
  productLineKey: ['productLineId', 'product_line'],
  scaleKey: ['scaleId', 'scale'],
  roadNameKey: ['factoryRoadNameId', 'road_name'],
  carTypeKey: ['carTypeId', 'car_type'],
  prototypeModelKey: ['prototypeModelId', 'prototype_model'],
  trackSystemKey: ['trackSystemId', 'track_system'],
};
const isKeyField = (field: FactField): field is KeyField => (KEY_FIELDS as readonly string[]).includes(field);

/**
 * An entry the person made up (a new maker, say) went to the catalog by name, and the catalog
 * published it under a list key the collection has no entry for: Apply gives the product's own
 * entry that key, so it is the listed one from now on (the maintainer, 2026-12-12). Never by itself on
 * approval (the reviewer may have picked another maker: Codex adversarial review of fa556a9):
 * the card names the entry first. Only while the entry has no key, still has the name that was
 * sent, and no other entry of the collection has the key.
 */
function entryToLink(
  db: Db,
  collectionId: string,
  p: ProductRow,
  field: FactField,
): { id: string; name: string; version: number; kind: ReferenceKind } | null {
  if (!isKeyField(field)) return null;
  const key = (p.communityFacts as CatalogFacts | null)?.[field];
  const text = ((p.catalogSent as SentRecord | null)?.unlisted as Partial<Record<KeyField, string>> | undefined)?.[
    field
  ];
  if (typeof key !== 'string' || !key || !text) return null;
  const [column, kind] = KEY_TARGETS[field];
  const entryId = p[column];
  if (!entryId) return null;
  const all = listReference(db, collectionId, kind, { includeHidden: true });
  // A retired seed key (seed/retired.ts) is listed under the key that replaced it.
  if (all.some((r) => r.globalKey === currentSeedKey(key))) return null;
  const entry = all.find((r) => r.id === entryId);
  if (!entry || entry.globalKey || entry.name.trim().toLowerCase() !== text.trim().toLowerCase()) return null;
  return { id: entry.id, name: entry.name, version: entry.version, kind };
}

/**
 * Facts checked against each other on save: the attributes belong to a category, a product
 * line and a track system to a maker. Applying one alone could fail on the other's old value,
 * both ways round, so the waiting offers of its partners are applied with it (review C8).
 */
const PARTNERS: Partial<Record<FactField, Exclude<FactField, 'identifiers'>[]>> = {
  category: ['attributes'],
  attributes: ['category'],
  manufacturerKey: ['productLineKey', 'trackSystemKey'],
  productLineKey: ['manufacturerKey', 'trackSystemKey'],
  trackSystemKey: ['manufacturerKey', 'productLineKey'],
  // The catalog's road brings the mark that goes with it (a blank one is the road's own: W41).
  roadNameKey: ['reportingMark'],
};

/**
 * Writes the catalog's value of one fact into the product, through the normal product save,
 * with the waiting partner facts it is checked against. Returns the fields it answered.
 */
function applyCatalogFact(
  db: Db,
  ctx: Context,
  p: ProductRow,
  field: FactField,
  link?: { entryId: string; key: string },
): FactField[] {
  const kept = p.communityFacts as CatalogFacts | null;
  if (!kept) throw new CoreError('validation_failed', msg('catalogLink.notOffered'));
  // A blank mark is the road's own: Apply writes the mark it stands for (W41).
  const catalog = withRoadMark(db, ctx.collectionId, p, kept);
  if (field === 'identifiers') {
    // The catalog's barcodes the product doesn't have yet are added; none are taken away.
    const mine = productFacts(db, ctx.collectionId, p).facts.identifiers;
    for (const ident of catalog.identifiers) {
      if (mine.some((m) => m.kind === ident.kind && m.value === ident.value)) continue;
      addIdentifier(db, ctx, p.id, { kind: ident.kind, value: ident.value });
    }
    return [field];
  }
  const patch = factPatch(db, ctx, p, catalog, field, link);
  // The catalog's key went to the collection's own entry instead: nothing else to save.
  if (!patch) return [field];
  const answered: FactField[] = [field];
  for (const partner of PARTNERS[field] ?? []) {
    if (!(p.catalogOffers ?? []).includes(partner)) continue;
    // A partner that would first need its own list entry linked stays waiting for its card.
    const more = factPatch(db, ctx, p, catalog, partner, undefined, false);
    if (!more) continue;
    Object.assign(patch, more);
    answered.push(partner);
  }
  // A product number and "only sold in a set" exclude each other (review Q3): the catalog's
  // number makes the piece one sold on its own, and the catalog's "only in a set" takes the
  // number away, so the other offer is answered with it.
  if (field === 'catalogNumber' && catalog.catalogNumber && p.soldOnlyInSet) {
    patch.soldOnlyInSet = false;
    if (!answered.includes('inSetOnly')) answered.push('inSetOnly');
  }
  if (field === 'inSetOnly' && catalog.inSetOnly && !answered.includes('catalogNumber')) answered.push('catalogNumber');
  updateProduct(db, ctx, p.id, { version: p.version, ...patch });
  return answered;
}

/**
 * The product change that gives one fact the catalog's value, or null when there is none to
 * save: a key given to the collection's own entry (done here), or, with `linkEntry` false, a
 * key that would need that.
 */
function factPatch(
  db: Db,
  ctx: Context,
  p: ProductRow,
  catalog: CatalogFacts,
  field: Exclude<FactField, 'identifiers'>,
  link?: { entryId: string; key: string },
  linkEntry = true,
): Record<string, unknown> | null {
  const value = catalog[field as keyof CatalogFacts];
  const missing = (name: string) =>
    new CoreError('validation_failed', msg('catalogLink.noListEntry', { name }), { field });
  const entryId = (kind: ReferenceKind, match: (r: { globalKey: string | null; name: string }) => boolean) =>
    listReference(db, ctx.collectionId, kind, { includeHidden: true }).find(match)?.id ?? null;

  if (isKeyField(field)) {
    const [column, kind] = KEY_TARGETS[field];
    const key = currentSeedKey(value as string | null);
    const found = key ? entryId(kind, (r) => r.globalKey === key) : null;
    if (key && !found) {
      const own = entryToLink(db, ctx.collectionId, p, field);
      if (!own) {
        if (!linkEntry) return null;
        throw missing(key);
      }
      if (!linkEntry) return null;
      // Only the entry and key the card named (an answer that came in since changes them: Codex
      // review of the review fix).
      if (link?.entryId !== own.id || link.key !== key)
        throw new CoreError('validation_failed', msg('catalogLink.offerChanged'), { field });
      const table = kindDef(own.kind).table;
      // Every copy using the entry now has the catalog's value: their kept-mine marks follow.
      const using = db
        .select({ id: products.id })
        .from(products)
        .where(and(eq(products.collectionId, ctx.collectionId), eq(products[column], own.id)))
        .all()
        .map((r) => r.id);
      trackOverridesOf(db, ctx, using, (t) => {
        t.update(table)
          .set({ globalKey: key, version: own.version + 1, updatedAt: Date.now() })
          .where(eq(table.id, own.id))
          .run();
      });
      writeAudit(db, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: sqlTableName(table),
        targetId: own.id,
        changes: { globalKey: [null, key] },
      });
      return null;
    }
    return { [column]: found };
  }
  switch (field) {
    case 'catalogNumber':
    case 'name':
    case 'category':
    case 'piecesPerPack':
    case 'isKit':
    case 'releaseLabel':
    case 'attributes':
      return { [field]: value };
    case 'inSetOnly':
      // The number goes with it: a piece only sold in a set has none of its own.
      return value ? { soldOnlyInSet: true, catalogNumber: null } : { soldOnlyInSet: false };
    case 'roadNumber':
      return { factoryRoadNumber: value };
    case 'reportingMark':
      return { factoryReportingMark: value };
    case 'paintScheme': {
      // The catalog keeps paint as text: the collection's entry of that name.
      const name = value as string | null;
      const found = name ? entryId('paint_scheme', (r) => r.name.toLowerCase() === name.toLowerCase()) : null;
      if (name && !found) {
        if (!linkEntry) return null;
        throw missing(name);
      }
      return { factoryPaintSchemeId: found };
    }
    case 'release':
      return { release: value };
    case 'msrp': {
      const m = value as CatalogFacts['msrp'];
      return { msrp: m ? { amountMinor: m.minor, currency: m.currency } : null };
    }
    default: {
      // A new fact field stops the build here until "Apply" knows where it goes (TS-10).
      const _exhaustive: never = field;
      throw new CoreError('validation_failed', msg('catalogSend.notAFact'));
    }
  }
}

// --- What the item page shows -------------------------------------------------------------

export interface CatalogOffer {
  field: FactField;
  /** The product's value and the catalog's, in the catalog's shape (list entries by global key). */
  mine: unknown;
  catalog: unknown;
  /** Apply gives this list entry of the collection's (one it suggested) the catalog's key. */
  linksEntry?: { id: string; name: string; key: string };
}

export interface CatalogCard {
  productId: string;
  source: ProductRow['source'];
  communityId: string | null;
  state: ProductRow['catalogSendState'];
  stateAt: number | null;
  reviewNote: string | null;
  /** Approved, but the catalog withdrew the product with no replacement: it stays the collection's own. */
  withdrawnByCatalog: boolean;
  /** Can it be sent now, and if not why (only for a product the collection made itself). */
  check: SendCheck | null;
  /** The kept lookup answer while fresh: the catalog's product with the same maker, number and road. */
  lookup: { productId: string | null; revision: number | null; similar: string[] } | null;
  /** Facts waiting for Apply / Keep mine. */
  offers: CatalogOffer[];
  /** On a copy: facts the person changed that can go as a correction (D4 S5). */
  corrections: SuggestedCorrection[];
  /** How many more would be offered but were dismissed ("Show dismissed corrections"). */
  dismissedCorrections: number;
}

/**
 * The kept lookup answer, only if asked with what the product would be asked today (an older
 * one, or one from before a list merge, can't be linked: the card asks again instead; Codex
 * review of bdb157a).
 */
function usableLookup(db: Db, collectionId: string, p: ProductRow, now: number): CatalogCard['lookup'] {
  const kept = freshCatalogLookup(p, now) as (CatalogCard['lookup'] & { asked?: unknown }) | null;
  return kept && sameQuery(kept.asked, catalogLookupQuery(db, collectionId, p.id)) ? kept : null;
}

export function catalogCard(db: Db, collectionId: string, productId: string, now = Date.now()): CatalogCard {
  const p = productRow(db, collectionId, productId);
  const lookup = usableLookup(db, collectionId, p, now);
  const corrections = correctionsOffered(db, collectionId, productId);
  const offers: CatalogOffer[] = [];
  const kept = p.communityFacts as CatalogFacts | null;
  // A blank mark shows as the road's own, which Apply writes (W41; Codex review of ee3c75d).
  const catalog = kept && withRoadMark(db, collectionId, p, kept);
  if (p.source === 'community' && catalog && p.catalogOffers?.length) {
    const { facts: mine, keep: withheld } = privateRoadFields(db, collectionId, p);
    for (const field of p.catalogOffers) {
      // A road made private since the offer was saved: never offered (Codex review F3).
      if (!isFactField(field) || withheld.includes(field)) continue;
      const own = entryToLink(db, collectionId, p, field);
      offers.push({
        field,
        mine: factValue(mine, field),
        catalog: factValue(catalog, field),
        ...(own
          ? { linksEntry: { id: own.id, name: own.name, key: currentSeedKey(catalog[field as KeyField] as string) } }
          : {}),
      });
    }
  }
  return {
    productId,
    source: p.source,
    communityId: p.communityId,
    state: p.catalogSendState,
    stateAt: p.catalogSendStateAt,
    reviewNote: p.catalogReviewNote,
    withdrawnByCatalog: p.source === 'local' && p.catalogSendState === 'approved',
    check: p.source === 'local' && p.deletedAt === null ? canSendToCatalog(db, collectionId, productId) : null,
    lookup,
    offers,
    corrections,
    dismissedCorrections:
      correctionsOffered(db, collectionId, productId, { includeDismissed: true }).length - corrections.length,
  };
}

/**
 * What to ask the catalog's lookup for one product (manufacturer key, catalog number, road
 * number), or null when it can't be asked (no listed manufacturer or no catalog number). The road
 * number goes only when its road name may be shared, the same filter as sending.
 */
export function catalogLookupQuery(
  db: Db,
  collectionId: string,
  productId: string,
): { maker: string; catalog: string; road: string | null } | null {
  const p = productRow(db, collectionId, productId);
  const { facts } = productFacts(db, collectionId, p);
  if (!facts.manufacturerKey || !facts.catalogNumber) return null;
  return { maker: facts.manufacturerKey, catalog: facts.catalogNumber, road: facts.roadNumber };
}

type LookupQuery = NonNullable<ReturnType<typeof catalogLookupQuery>>;

const sameQuery = (a: unknown, b: LookupQuery | null) =>
  !!a && !!b && JSON.stringify(a) === JSON.stringify({ maker: b.maker, catalog: b.catalog, road: b.road });

/**
 * Keeps a lookup answer, with what was asked, only when the product is still the version it was
 * asked for and would still be asked the same (a list merge can change its manufacturer's key
 * without a new version). Returns whether it was kept (Codex reviews of ed9de69 and 80fa75e).
 */
export function recordLookupForVersion(
  db: Db,
  collectionId: string,
  productId: string,
  askedAtVersion: number,
  query: LookupQuery,
  answer: Record<string, unknown>,
  now = Date.now(),
): boolean {
  if (productRow(db, collectionId, productId).version !== askedAtVersion) return false;
  if (!sameQuery(query, catalogLookupQuery(db, collectionId, productId))) return false;
  const asked = { maker: query.maker, catalog: query.catalog, road: query.road };
  recordCatalogLookup(db, collectionId, productId, { ...answer, asked }, now);
  return true;
}

/**
 * Link to the catalog's copy, from the card: only to the product the kept lookup found (asked
 * with what the product would be asked today), for the version the person saw. `requestedId` is
 * the id the card offered; `catalogProduct` is the catalog's answer for it, which may be the
 * product it was merged into since (the catalog follows replacements), and that one is linked.
 */
export function linkToLookupMatch(
  db: Db,
  ctx: Context,
  productId: string,
  version: number,
  requestedId: string,
  catalogProduct: unknown,
  now = Date.now(),
): void {
  const p = productRow(db, ctx.collectionId, productId);
  if (p.version !== version) throw new CoreError('version_conflict', msg('catalogLink.changed'));
  const kept = freshCatalogLookup(p, now) as { productId?: unknown; asked?: unknown } | null;
  if (
    !kept?.productId ||
    kept.productId !== requestedId ||
    !sameQuery(kept.asked, catalogLookupQuery(db, ctx.collectionId, productId))
  )
    throw new CoreError('validation_failed', msg('catalogLink.notTheMatch'));
  linkToCatalogProduct(db, ctx, productId, catalogProduct, null, now);
}

// --- The bulk page ---------------------------------------------------------------------------

export interface CatalogCandidate {
  productId: string;
  /** For Link to the catalog's copy (it checks the version the person saw). */
  version: number;
  name: string;
  category: ProductRow['category'];
  manufacturerId: string | null;
  catalogNumber: string | null;
  /** The road name and number as delivered, so look-alike products can be told apart on the page. */
  roadNameId: string | null;
  roadNumber: string | null;
  isPack: boolean;
  state: ProductRow['catalogSendState'];
  reviewNote: string | null;
  /** The kept lookup answer, when fresh and asked with what the product would be asked today. */
  lookup: CatalogCard['lookup'];
  /**
   * Whether the catalog can be asked about it at all: a maker the catalog doesn't list yet (sent
   * as a suggestion) or no product number can't be looked up, so it is never "checked"
   * (Antigravity review Q4).
   */
  canLookup: boolean;
  check: SendCheck;
}

/**
 * The products something in the collection uses: an item not in the trash, or a piece of a pack
 * that one uses. A product left behind when its items went (an earlier entry of the same set)
 * isn't on the bulk page: nobody could find where it came from (the maintainer, 2026-12-12).
 */
function productsInUse(db: Db, collectionId: string): Set<string> {
  const used = new Set(
    db
      .select({ id: items.productId })
      .from(items)
      .where(and(eq(items.collectionId, collectionId), isNull(items.deletedAt)))
      .all()
      .flatMap((r) => (r.id ? [r.id] : [])),
  );
  const contents = db
    .select({ parent: productContents.parentProductId, child: productContents.childProductId })
    .from(productContents)
    .where(eq(productContents.collectionId, collectionId))
    .all();
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of contents)
      if (used.has(c.parent) && !used.has(c.child)) {
        used.add(c.child);
        grew = true;
      }
  }
  return used;
}

/**
 * Every product the collection made itself that the bulk page lists (§6.2 "The bulk page"):
 * used by an item (or a piece of a pack one uses), not in the trash, not approved. Worked out
 * locally; nothing asks the catalog.
 */
export function catalogCandidates(db: Db, collectionId: string, now = Date.now()): CatalogCandidate[] {
  const inUse = productsInUse(db, collectionId);
  const rows = db
    .select()
    .from(products)
    .where(and(eq(products.collectionId, collectionId), eq(products.source, 'local'), isNull(products.deletedAt)))
    .all()
    .filter((p) => p.catalogSendState !== 'approved' && inUse.has(p.id));
  const packs = new Set(
    db
      .select({ id: productContents.parentProductId })
      .from(productContents)
      .where(eq(productContents.collectionId, collectionId))
      .all()
      .map((r) => r.id),
  );
  return rows
    .map((p) => ({
      productId: p.id,
      version: p.version,
      name: p.name,
      category: p.category,
      manufacturerId: p.manufacturerId,
      catalogNumber: p.catalogNumberRaw,
      roadNameId: p.factoryRoadNameId,
      roadNumber: p.factoryRoadNumber,
      isPack: packs.has(p.id),
      state: p.catalogSendState,
      reviewNote: p.catalogReviewNote,
      lookup: usableLookup(db, collectionId, p, now),
      canLookup: catalogLookupQuery(db, collectionId, p.id) !== null,
      check: canSendToCatalog(db, collectionId, p.id),
    }))
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name) ||
        // Look-alikes (one name, several road numbers) in road number order: 9 before 10.
        (a.roadNumber ?? '').localeCompare(b.roadNumber ?? '', undefined, { numeric: true }),
    );
}

/**
 * The install's submit key was forgotten because the catalog no longer knows it (it was reset or
 * restored from an older copy). What waited for review under it will never be answered, so every
 * collection's waiting products go back to not sent and can be sent again with the new key.
 * Never used for a blocked key: that one can't be forgotten (the maintainer, 2026-12-12).
 */
export function forgetCatalogSubmissions(db: Db, actor: Context['actor'], now = Date.now()): number {
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const waiting = t.select().from(products).where(eq(products.catalogSendState, 'submitted')).all();
    for (const p of waiting)
      setSendState(t, { collectionId: p.collectionId, actor }, p, 'none', now, {
        catalogSubmissionId: null,
        catalogReviewNote: null,
      });
    return waiting.length;
  });
}
