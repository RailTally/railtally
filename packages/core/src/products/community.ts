// Using a product from the community catalog (docs/community-catalog.md §7.3): the catalog
// product is copied into the collection as an ordinary product with `source = community`, its
// catalog id and revision, licence and credit. The copy is the collection's own; nothing changes
// in it unless the person asks (update checks come in a later phase).
//
// The catalog names its manufacturer, scale, road name and so on by the seed `global_key`
// (`mfr:atlas`, `road:cn`), which every collection's starter lists carry, so they map onto the
// collection's own entries whatever they've been renamed to. A key the collection doesn't have
// (a region it didn't load, say) leaves that field empty rather than guessing.

import type { Db } from '@railtally/db';
import { products } from '@railtally/db/schema';
import { CATEGORIES } from '@railtally/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';
import type { ReferenceKind } from '../reference/registry.ts';
import { listReference } from '../reference/service.ts';
import { currentSeedKey } from '../seed/retired.ts';
import { placeInLinkedSeries } from '../series/copy.ts';
import { parseInput } from '../validation.ts';
import { factsFromCatalogProduct } from './catalog-facts.ts';
import { addIdentifier, createProduct, getProduct, type ProductView, setProductContents } from './service.ts';

const key = z.string().max(120).nullable();

/** What RailTally reads from a catalog product (a subset of the catalog's answer). */
export const CatalogProductInput = z.object({
  id: z.string().min(1).max(60),
  revision: z.number().int().positive(),
  category: z.enum(CATEGORIES),
  manufacturerKey: z.string().max(120),
  productLineKey: key,
  catalogNumber: z.string().max(80),
  scaleKey: key,
  name: z.string().min(1).max(200),
  roadNameKey: key,
  roadNumber: z.string().max(40).nullable(),
  reportingMark: z.string().max(6).nullable(),
  /**
   * The catalog keeps paint as text, and a product's attributes; answers before D4 didn't read
   * them. Kept so an approval's snapshot compares them too (§6.2, D4 S4); a copy doesn't write
   * paint (it would need a list entry).
   */
  paintScheme: z.string().max(120).nullable().optional(),
  attributes: z.record(z.string().max(60), z.unknown()).optional(),
  carTypeKey: key,
  prototypeModelKey: key,
  trackSystemKey: key,
  piecesPerPack: z.number().int().min(1).max(10_000),
  isKit: z.boolean(),
  /** A set's piece sold only in the set (2026-12-12); answers before that don't have it. */
  inSetOnly: z.boolean().optional(),
  releases: z
    .array(
      z.object({
        label: z.string().max(120).nullable(),
        on: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable(),
        precision: z.enum(['day', 'month', 'year']).nullable(),
        msrpMinor: z.number().int().min(0).nullable(),
        msrpCurrency: z
          .string()
          .regex(/^[A-Z]{3}$/)
          .nullable(),
      }),
    )
    .max(50),
  identifiers: z.array(z.object({ kind: z.string().max(20), value: z.string().max(40) })).max(50),
  /** What a set or pack holds (§13 2026-12-11, T7); older catalogs don't send it. */
  contents: z
    .array(
      z.object({
        productId: z.string().max(60).nullable(),
        catalogNumber: z.string().max(80).nullable(),
        name: z.string().max(200).nullable(),
        quantity: z.number().int().min(1).max(10_000),
      }),
    )
    .max(200)
    .default([]),
  licence: z.enum(['CC0-1.0', 'CC-BY-4.0', 'ODbL-1.0']),
  // Every credit the data needs, joined with "; ": a product can hold releases under several
  // uploads' credits (catalog batch 8, 2026-12-09). Room for the worst case: the product's own
  // and 50 releases', each at most 300 characters (Codex adversarial review of 97f46d0).
  credit: z
    .string()
    .max(51 * 302)
    .nullable(),
});
export type CatalogProduct = z.infer<typeof CatalogProductInput>;

/** The collection's product already copied from this catalog product, if any. */
export function findCommunityProduct(db: Db, collectionId: string, communityId: string): string | null {
  return (
    db
      .select({ id: products.id })
      .from(products)
      .where(
        and(eq(products.collectionId, collectionId), eq(products.communityId, communityId), isNull(products.deletedAt)),
      )
      .get()?.id ?? null
  );
}

/**
 * Copies a catalog product into the collection (or returns the copy it already has). A set or
 * pack brings what it holds (§13 2026-12-11, T7): `pieces` are the catalog products its contents
 * name, fetched by the caller; each is copied too (or its copy reused) and listed in the new
 * product's contents. A piece the catalog didn't send is left out, except in a track pack, where
 * it becomes a new piece by its name. Everything is copied in one transaction. With `category`
 * (an item's Edit page), a product of another category is refused before anything is copied,
 * judged on what would be returned: the collection's copy when it has one (it may have been
 * recategorised), else the catalog's.
 */
export function useCatalogProduct(
  db: Db,
  ctx: Context,
  input: unknown,
  pieces: unknown[] = [],
  opts: { category?: string } = {},
): ProductView {
  const c = parseInput(CatalogProductInput, input);
  const existing = findCommunityProduct(db, ctx.collectionId, c.id);
  const copy = existing ? getProduct(db, ctx.collectionId, existing) : null;
  if (opts.category !== undefined && (copy?.category ?? c.category) !== opts.category) {
    throw new CoreError('validation_failed', msg('catalogLink.otherCategory'), { category: opts.category });
  }
  if (copy) return copy;
  const fetched = pieces.map((p) => parseInput(CatalogProductInput, p));
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const id = copyOne(t, ctx, c);
    const list: unknown[] = [];
    for (const content of c.contents) {
      const piece = content.productId ? fetched.find((p) => p.id === content.productId) : undefined;
      if (piece) {
        const childId = findCommunityProduct(t, ctx.collectionId, piece.id) ?? copyOne(t, ctx, piece);
        list.push({ childProductId: childId, quantity: content.quantity });
      } else if (c.category === 'track' && content.name) {
        list.push({
          newPiece: { name: content.name, catalogNumber: content.catalogNumber },
          quantity: content.quantity,
        });
      }
    }
    if (list.length > 0) setProductContents(t, ctx, id, list);
    return getProduct(t, ctx.collectionId, id);
  });
}

/** One catalog product as a new product of the collection (no contents); its id. */
function copyOne(db: Db, ctx: Context, c: CatalogProduct): string {
  const byKey = new Map<ReferenceKind, Map<string, string>>();
  const idFor = (kind: ReferenceKind, globalKey: string | null): string | null => {
    if (!globalKey) return null;
    let map = byKey.get(kind);
    if (!map) {
      map = new Map(
        listReference(db, ctx.collectionId, kind, { includeHidden: true })
          .filter((r) => r.globalKey)
          .map((r) => [r.globalKey as string, r.id]),
      );
      byKey.set(kind, map);
    }
    // Catalog products made before a seed entry was retired still name it (seed/retired.ts).
    return map.get(currentSeedKey(globalKey)) ?? null;
  };

  // The newest release gives the product's release date, label and MSRP.
  const latest = [...c.releases].sort((a, b) => (a.on ?? '').localeCompare(b.on ?? '')).pop() ?? null;
  const manufacturerId = idFor('manufacturer', c.manufacturerKey);

  {
    const t = db;
    const { product } = createProduct(t, ctx, {
      category: c.category,
      name: c.name,
      manufacturerId,
      productLineId: idFor('product_line', c.productLineKey),
      catalogNumber: c.catalogNumber || null,
      scaleId: idFor('scale', c.scaleKey),
      prototypeModelId: idFor('prototype_model', c.prototypeModelKey),
      carTypeId: idFor('car_type', c.carTypeKey),
      trackSystemId: c.category === 'track' ? idFor('track_system', c.trackSystemKey) : null,
      factoryRoadNameId: idFor('road_name', c.roadNameKey),
      factoryRoadNumber: c.roadNumber,
      factoryReportingMark: c.reportingMark,
      releaseLabel: latest?.label ?? null,
      release: latest?.on && latest.precision ? { on: latest.on, precision: latest.precision } : null,
      msrp:
        latest?.msrpMinor != null && latest.msrpCurrency
          ? { amountMinor: latest.msrpMinor, currency: latest.msrpCurrency }
          : null,
      piecesPerPack: c.piecesPerPack,
      isKit: c.isKit,
      soldOnlyInSet: c.inSetOnly ?? false,
    });
    t.update(products)
      .set({
        source: 'community',
        communityId: c.id,
        communityRevision: c.revision,
        communityLicence: c.licence,
        communityCredit: c.credit, // shown whatever the licence (a thank-you for CC0)
        // What the catalog said, so a later local change can be told from a change back.
        communityFacts: { ...factsFromCatalogProduct(c) },
      })
      .where(eq(products.id, product.id))
      .run();
    for (const ident of c.identifiers) {
      if (!['upc', 'ean', 'jan', 'mfr_sku'].includes(ident.kind)) continue;
      addIdentifier(t, ctx, product.id, { kind: ident.kind, value: ident.value });
    }
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'products',
      targetId: product.id,
      changes: { communityId: [null, c.id], source: ['local', 'community'] },
    });
    // A series copied from the catalog that lists this car gets it in its place (SR6c).
    placeInLinkedSeries(t, ctx, product.id, c.id);
    return product.id;
  }
}
