// Reads one product's facts in the catalog's shape (catalog-facts.ts), with the privacy filter
// applied (docs/community-catalog.md §6.2, CLAUDE.md privacy rules). Only the product's own factory
// facts are read: never its description, the items, prices paid, values, notes, photos, locations,
// members, serial numbers, shops or unconfirmed box scans (those wait on the item, items.box_barcode).

import type { Db } from '@railtally/db';
import { productIdentifiers, products } from '@railtally/db/schema';
import { and, eq } from 'drizzle-orm';
import { writeAudit } from '../audit.ts';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';
import { cleanText, normalizeIdentifier } from '../normalize.ts';
import type { ReferenceKind } from '../reference/registry.ts';
import { getReference, listReference } from '../reference/service.ts';
import { currentSeedKey } from '../seed/retired.ts';
import {
  type CatalogFacts,
  type FactField,
  type KeyField,
  nextOverrides,
  SENT_IDENTIFIER_KINDS,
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
   * The road name's own mark, when the product's mark is blank (blank means the road's own).
   * `catalogHasIt`: the road is an untouched entry of the built-in list, whose marks the catalog
   * has, so the mark stays blank in what is sent. Otherwise a send puts it in (catalog-send.ts).
   * Never part of `facts`: those are the product's own and are compared with the catalog's to
   * keep local_overrides in step, which a road's mark or edits must not change (reviews of f734df0).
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
  let reportingMark = p.factoryReportingMark ?? null;
  if (privateRoad && reportingMark) {
    withheld.push('reportingMark');
    reportingMark = null;
  }
  // A blank mark means the road name's own. The catalog reads it that way and fills it in from
  // its road list, which has the same marks as the built-in list. When the catalog can't know the
  // mark (a road name it doesn't have yet, one made here and linked later, or one edited here) a
  // send puts the road's own mark in (the maintainer, 2026-12-18).
  let roadOwnMark: ProductFacts['roadOwnMark'] = null;
  const ownMark = road && !privateRoad ? cleanText(road.reportingMark as string | null) : null;
  // The road's own mark typed in on the product says the same as a blank: kept blank here, so it
  // reads the same as the catalog's either way (the maintainer, 2026-12-18, W41).
  if (sameMark(reportingMark, ownMark)) reportingMark = null;
  if (!cleanText(reportingMark) && ownMark && road) {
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
 * mark means the road name's own, so a mark equal to its road's own reads as blank, as the
 * product's own facts do (the maintainer, 2026-12-18, W41: after an approval, a copy showed the
 * mark as changed though both meant the same). The road is the one the facts name by key, from
 * this collection's lists; when they name none, or one this collection doesn't have yet, it is
 * the product's own road (one made here, which the reviewer may have added to the list).
 */
export function marksAsRoads(db: Db, collectionId: string, p: ProductRow, facts: CatalogFacts): CatalogFacts {
  if (!facts.reportingMark) return facts;
  const key = currentSeedKey(facts.roadNameKey ?? null);
  let roadMark: string | null | undefined;
  if (key) {
    const entry = listReference(db, collectionId, 'road_name', { includeHidden: true }).find(
      (r) => r.globalKey === key,
    );
    if (entry) roadMark = (entry.reportingMark as string | null) ?? null;
  }
  if (roadMark === undefined && p.factoryRoadNameId) {
    const own = getReference(db, collectionId, 'road_name', p.factoryRoadNameId);
    // A private road's mark is never compared: its facts stay here (catalog-send.ts).
    if (own.shareWithCommunity !== false) roadMark = (own.reportingMark as string | null) ?? null;
  }
  return sameMark(facts.reportingMark, roadMark) ? { ...facts, reportingMark: null } : facts;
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
      .map((p) => ({ id: p.id, factsBefore: productFacts(t, ctx.collectionId, p).facts }));
    const result = change(t);
    for (const { id, factsBefore } of copies) {
      const after = productRow(t, ctx.collectionId, id);
      const current = [...after.localOverrides].sort();
      const catalog = (after.communityFacts as CatalogFacts | null) ?? null;
      const next = nextOverrides(
        current,
        factsBefore,
        productFacts(t, ctx.collectionId, after).facts,
        catalog && marksAsRoads(t, ctx.collectionId, after, catalog),
      );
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
