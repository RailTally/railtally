// Reads one product's facts in the catalog's shape (catalog-facts.ts), with the privacy filter
// applied (docs/community-catalog.md §6.2, CLAUDE.md privacy rules). Only the product's own factory
// facts are read: never its description, the items, prices paid, values, notes, photos, locations,
// members, serial numbers, shops or unconfirmed box scans (those wait on the item, items.box_barcode).

import type { Db } from '@railtally/db';
import { productIdentifiers, products, roadNames } from '@railtally/db/schema';
import { and, eq, isNull } from 'drizzle-orm';
import { writeAudit } from '../audit.ts';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';
import { cleanText, normalizeIdentifier } from '../normalize.ts';
import type { ReferenceKind } from '../reference/registry.ts';
import { getReference } from '../reference/service.ts';
import { currentSeedKey } from '../seed/retired.ts';
import {
  type CatalogFacts,
  type FactField,
  type KeyField,
  nextOverrides,
  SENT_IDENTIFIER_KINDS,
  sameFact,
  sortIdentifiers,
} from './catalog-facts.ts';

type ProductRow = typeof products.$inferSelect;

export interface ProductFacts {
  facts: CatalogFacts;
  /** Fields left blank on purpose (a road name kept private, and its mark and paint with it). */
  withheld: FactField[];
  /** The private road name's words, to check the product's name for them. */
  privateRoad: { name: string; reportingMark: string | null } | null;
  /**
   * Set when the product's mark is its road name's own (left blank, which means the road's own,
   * or typed in). `facts.reportingMark` then carries that mark, so it compares with the catalog's
   * whatever the catalog wrote (W41). `catalogHasIt`: the road is an untouched entry of the
   * built-in list, whose marks the catalog has, so a send leaves the mark blank (catalog-send.ts).
   */
  roadOwnMark: { mark: string; catalogHasIt: boolean } | null;
}

const KEY_LINKS: [KeyField, keyof ProductRow, ReferenceKind][] = [
  ['manufacturerKey', 'manufacturerId', 'manufacturer'],
  ['productLineKey', 'productLineId', 'product_line'],
  ['scaleKey', 'scaleId', 'scale'],
  ['carTypeKey', 'carTypeId', 'car_type'],
  ['prototypeModelKey', 'prototypeModelId', 'prototype_model'],
  ['trackSystemKey', 'trackSystemId', 'track_system'],
];

export function productRow(db: Db, collectionId: string, productId: string): ProductRow {
  const row = db
    .select()
    .from(products)
    .where(and(eq(products.id, productId), eq(products.collectionId, collectionId)))
    .get();
  if (!row) throw new CoreError('not_found', msg('products.suchProductCollection'), { productId });
  return row;
}

export function productFacts(db: Db, collectionId: string, productOrId: string | ProductRow): ProductFacts {
  const p = typeof productOrId === 'string' ? productRow(db, collectionId, productOrId) : productOrId;
  const unlisted: CatalogFacts['unlisted'] = {};
  const keys: Partial<Record<KeyField, string | null>> = {};
  for (const [field, column, kind] of KEY_LINKS) {
    const refId = p[column] as string | null;
    if (!refId || (field === 'trackSystemKey' && p.category !== 'track')) {
      keys[field] = null;
      continue;
    }
    const ref = getReference(db, collectionId, kind, refId);
    keys[field] = ref.globalKey ?? null;
    if (!ref.globalKey) unlisted[field] = ref.name;
  }

  const withheld: FactField[] = [];
  let privateRoad: ProductFacts['privateRoad'] = null;
  let roadNameKey: string | null = null;
  let road: ReturnType<typeof getReference> | null = null;
  if (p.factoryRoadNameId) {
    road = getReference(db, collectionId, 'road_name', p.factoryRoadNameId);
    if (road.shareWithCommunity === false) {
      // Nothing about a private road leaves the install: not its key, not its name.
      withheld.push('roadNameKey');
      privateRoad = { name: road.name, reportingMark: (road.reportingMark as string | null) ?? null };
    } else {
      roadNameKey = road.globalKey ?? null;
      if (!road.globalKey) unlisted.roadNameKey = road.name;
    }
  }
  // The mark as lettered goes with the road: a private road's own mark, or any mark it carries,
  // stays here (Codex adversarial review of b801c93).
  let reportingMark = cleanText(p.factoryReportingMark);
  if (privateRoad && reportingMark) {
    withheld.push('reportingMark');
    reportingMark = null;
  }
  // A blank mark means the road name's own, so the facts carry the mark it stands for: compared
  // with the catalog's, a blank and the road's own read the same (the maintainer, 2026-12-18,
  // W41). A private road's mark never counts. The catalog reads a blank the same way and fills it
  // in from its road list, which has the built-in list's marks, so a send leaves the road's own
  // mark blank when the catalog has it (catalog-send.ts `outgoingFacts`).
  let roadOwnMark: ProductFacts['roadOwnMark'] = null;
  const ownMark = road && !privateRoad ? cleanText(road.reportingMark as string | null) : null;
  // The road's own mark typed in any case reads as the road's spelling (Codex review of ee3c75d).
  if (!reportingMark || sameMark(reportingMark, ownMark)) reportingMark = ownMark ?? reportingMark;
  if (road && ownMark && sameMark(reportingMark, ownMark)) {
    const catalogHasIt = !!road.globalKey && road.origin !== 'user' && road.userModified === false;
    roadOwnMark = { mark: ownMark, catalogHasIt };
  }
  let paintScheme: string | null = null;
  if (p.factoryPaintSchemeId) {
    if (privateRoad)
      withheld.push('paintScheme'); // a scheme usually carries its road's name
    else paintScheme = getReference(db, collectionId, 'paint_scheme', p.factoryPaintSchemeId).name;
  }

  const identifiers: { kind: string; value: string }[] = [];
  for (const ident of db.select().from(productIdentifiers).where(eq(productIdentifiers.productId, p.id)).all()) {
    // A shop's own number, or a code noted with the shop it came from, stays here.
    if (!(SENT_IDENTIFIER_KINDS as readonly string[]).includes(ident.kind) || ident.retailerId) continue;
    const value = normalizeIdentifier(ident.kind, ident.value);
    if (value && !identifiers.some((i) => i.kind === ident.kind && i.value === value)) {
      identifiers.push({ kind: ident.kind, value });
    }
  }

  const facts: CatalogFacts = {
    category: p.category,
    manufacturerKey: keys.manufacturerKey ?? null,
    productLineKey: keys.productLineKey ?? null,
    catalogNumber: cleanText(p.catalogNumberRaw),
    scaleKey: keys.scaleKey ?? null,
    name: p.name,
    roadNameKey,
    roadNumber: cleanText(p.factoryRoadNumber),
    reportingMark,
    paintScheme,
    carTypeKey: keys.carTypeKey ?? null,
    prototypeModelKey: keys.prototypeModelKey ?? null,
    trackSystemKey: keys.trackSystemKey ?? null,
    piecesPerPack: p.piecesPerPack,
    isKit: p.isKit,
    inSetOnly: p.soldOnlyInSet,
    releaseLabel: cleanText(p.releaseLabel),
    release: p.releaseOn && p.releasePrecision ? { on: p.releaseOn, precision: p.releasePrecision } : null,
    msrp: p.msrpMinor != null && p.msrpCurrency ? { minor: p.msrpMinor, currency: p.msrpCurrency } : null,
    attributes: (p.attributes ?? {}) as Record<string, unknown>,
    identifiers: sortIdentifiers(identifiers),
    unlisted,
  };
  return { facts, withheld, privateRoad, roadOwnMark };
}

/** Two reporting marks are the same when they read the same, case and spaces aside. */
function sameMark(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = cleanText(a)?.toUpperCase() ?? null;
  return x !== null && x === (cleanText(b)?.toUpperCase() ?? null);
}

/**
 * The catalog's facts (or what was sent) as they compare with the product's: a blank reporting
 * mark means the road name's own, so it reads as that road's mark, as the product's own facts do
 * (the maintainer, 2026-12-18, W41: after an approval, a copy showed the mark as changed though
 * both meant the same). The road is the one the facts name by key, in this collection's lists;
 * when they name none, or one the collection doesn't have yet, it is the product's own road if
 * that has no key either (one made here, which the reviewer may have added to the list). A road
 * kept private is never read: its mark stays here (catalog-send.ts).
 */
export function withRoadMark(db: Db, collectionId: string, p: ProductRow, facts: CatalogFacts): CatalogFacts {
  const given = cleanText(facts.reportingMark);
  const key = currentSeedKey(facts.roadNameKey ?? null);
  let road: { reportingMark: string | null; shareWithCommunity: boolean | null } | undefined = key
    ? db
        .select({ reportingMark: roadNames.reportingMark, shareWithCommunity: roadNames.shareWithCommunity })
        .from(roadNames)
        .where(
          and(
            eq(roadNames.collectionId, collectionId),
            eq(roadNames.globalKey, key),
            isNull(roadNames.deletedAt),
            isNull(roadNames.mergedIntoId),
          ),
        )
        .get()
    : undefined;
  if (!road && p.factoryRoadNameId) {
    const own = getReference(db, collectionId, 'road_name', p.factoryRoadNameId);
    if (!own.globalKey) {
      road = {
        reportingMark: (own.reportingMark as string | null) ?? null,
        shareWithCommunity: (own.shareWithCommunity as boolean | null) ?? null,
      };
    }
  }
  const mark = road && road.shareWithCommunity !== false ? cleanText(road.reportingMark) : null;
  // A blank is the road's mark; the road's mark written out in any case reads as its spelling.
  if (mark && (!given || sameMark(given, mark))) return { ...facts, reportingMark: mark };
  return facts;
}

/**
 * Keeps `local_overrides` in step when `change` edits a product copied from the catalog
 * (data-model §13 2026-12-11): every write path that changes a product's facts goes through this.
 * Runs `change` in one transaction with the override update and returns its result; a product the
 * collection made itself is left alone.
 */
export function trackOverrides<T>(db: Db, ctx: Context, productId: string, change: (db: Db) => T): T {
  return trackOverridesOf(db, ctx, [productId], change);
}

/**
 * The same for a change that can touch many products at once, such as merging two list entries
 * (a copy's manufacturer or road name becomes another one's: S3 leftover, closed 2026-12-12).
 */
export function trackOverridesOf<T>(db: Db, ctx: Context, productIds: string[], change: (db: Db) => T): T {
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const copies = productIds
      .map((id) => productRow(t, ctx.collectionId, id))
      .filter((p) => p.source === 'community')
      .map((p) => ({
        id: p.id,
        factsBefore: productFacts(t, ctx.collectionId, p).facts,
        // The catalog's blank mark reads as a road's mark, which the change may edit too.
        catalogBefore: p.communityFacts
          ? withRoadMark(t, ctx.collectionId, p, p.communityFacts as unknown as CatalogFacts)
          : null,
      }));
    const result = change(t);
    for (const { id, factsBefore, catalogBefore } of copies) {
      const after = productRow(t, ctx.collectionId, id);
      const current = [...after.localOverrides].sort();
      const kept = (after.communityFacts as CatalogFacts | null) ?? null;
      const catalog = kept && withRoadMark(t, ctx.collectionId, after, kept);
      const factsAfter = productFacts(t, ctx.collectionId, after).facts;
      let next = nextOverrides(current, factsBefore, factsAfter, catalog);
      // The catalog's mark as read changed (a road's mark edited) while the product's didn't:
      // whether they differ is worked out again (Codex review of ee3c75d).
      if (catalog && catalogBefore && !sameFact(catalogBefore, catalog, 'reportingMark')) {
        const set = new Set(next.filter((f) => f !== 'reportingMark'));
        if (!sameFact(factsAfter, catalog, 'reportingMark')) set.add('reportingMark');
        next = [...set].sort();
      }
      if (JSON.stringify(next) === JSON.stringify(current)) continue;
      t.update(products).set({ localOverrides: next }).where(eq(products.id, id)).run();
      writeAudit(t, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: 'products',
        targetId: id,
        changes: { localOverrides: [current, next] },
      });
    }
    return result;
  });
}
