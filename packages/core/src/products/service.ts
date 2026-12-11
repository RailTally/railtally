// Products (roadmap 1.4): what manufacturers made, as delivered.
//
//  - Identity is manufacturer + normalized catalog number. It is deliberately NOT unique:
//    dirty imports and reused numbers exist, so likely duplicates come back as warnings.
//  - Barcodes live in product_identifiers (a product can have several; manufacturers
//    reuse UPCs, so a barcode is a lookup hint, not an identity).
//  - Pack contents say what a set or variety pack contains (used by packs and track lots).

import type { Db } from '@railtally/db';
import { items, productContents, productIdentifiers, products, trackMovements } from '@railtally/db/schema';
import { CATEGORIES, type Category, IDENTIFIER_KINDS } from '@railtally/shared';
import { and, asc, eq, inArray, isNull, ne, or, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import { type Context, checkReferenceLinks, checkVersion, id, money } from '../common.ts';
import { CoreError } from '../errors.ts';
import { messageText, msg } from '../messages.ts';
import { cleanText, normalizeCatalogNumber, normalizeIdentifier, normalizeRoadNumber } from '../normalize.ts';
import type { ReferenceKind } from '../reference/registry.ts';
import { getReference } from '../reference/service.ts';
import { reindexProductItems } from '../search.ts';
import { fuzzyDate, PRODUCT_ATTRIBUTES, parseInput, reportingMark, requiredText, text } from '../validation.ts';

export type ProductRow = typeof products.$inferSelect;
export type IdentifierRow = typeof productIdentifiers.$inferSelect;

export interface ProductView extends ProductRow {
  identifiers: IdentifierRow[];
  contents: {
    childProductId: string;
    quantity: number;
    position: number;
    childName: string;
    childCategory: Category;
  }[];
}

export interface Warning {
  code: 'possible_duplicate' | 'shared_barcode';
  message: string;
  productIds: string[];
}

const LINKS: Record<string, ReferenceKind> = {
  manufacturerId: 'manufacturer',
  productLineId: 'product_line',
  scaleId: 'scale',
  prototypeModelId: 'prototype_model',
  carTypeId: 'car_type',
  trackSystemId: 'track_system',
  factoryRoadNameId: 'road_name',
  factoryPaintSchemeId: 'paint_scheme',
};

const FIELDS = {
  category: z.enum(CATEGORIES),
  manufacturerId: id.nullable(),
  productLineId: id.nullable(),
  catalogNumber: text(80).nullable(),
  scaleId: id.nullable(),
  name: requiredText(200),
  description: text(4000).nullable(),
  prototypeModelId: id.nullable(),
  carTypeId: id.nullable(),
  trackSystemId: id.nullable(),
  factoryRoadNameId: id.nullable(),
  factoryRoadNumber: text(40).nullable(),
  /** Mark as lettered when it isn't the road name's own. */
  factoryReportingMark: reportingMark.nullable(),
  factoryPaintSchemeId: id.nullable(),
  releaseLabel: text(120).nullable(),
  release: fuzzyDate.nullable(),
  msrp: money.nullable(),
  piecesPerPack: z.number().int().min(1).max(10_000),
  isKit: z.boolean(),
  attributes: z.record(z.string(), z.unknown()),
};

export const CreateProduct = z.strictObject(FIELDS).partial().required({ category: true, name: true });
const UpdateProduct = z
  .strictObject({ version: z.number().int().positive(), ...FIELDS })
  .partial()
  .required({ version: true });

type ProductInput = z.infer<typeof CreateProduct>;

/** API-shaped input -> table columns. Only keys present in the input are returned. */
function toColumns(input: Partial<ProductInput>): Partial<typeof products.$inferInsert> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    switch (key) {
      case 'catalogNumber':
        out.catalogNumberRaw = value ?? null;
        out.catalogNumberNorm = normalizeCatalogNumber(value as string | null);
        break;
      case 'factoryRoadNumber':
        out.factoryRoadNumber = value ?? null;
        out.factoryRoadNumberNorm = normalizeRoadNumber(value as string | null);
        break;
      case 'release': {
        const r = value as { on: string; precision: string } | null;
        out.releaseOn = r?.on ?? null;
        out.releasePrecision = r?.precision ?? null;
        break;
      }
      case 'msrp': {
        const m = value as { amountMinor: number; currency: string } | null;
        out.msrpMinor = m?.amountMinor ?? null;
        out.msrpCurrency = m?.currency ?? null;
        break;
      }
      default:
        out[key] = value;
    }
  }
  return out as Partial<typeof products.$inferInsert>;
}

function checkProductLinks(db: Db, ctx: Context, values: Record<string, unknown>, manufacturerId: string | null): void {
  checkReferenceLinks(db, ctx.collectionId, LINKS, values);
  if (typeof values.trackSystemId === 'string' && manufacturerId) {
    const system = getReference(db, ctx.collectionId, 'track_system', values.trackSystemId);
    if (system.manufacturerId && system.manufacturerId !== manufacturerId) {
      throw new CoreError('validation_failed', msg('products.trackSystemMadeDifferent'), {
        fields: { trackSystemId: ['belongs to another manufacturer'] },
      });
    }
  }
  if (typeof values.productLineId === 'string') {
    const line = getReference(db, ctx.collectionId, 'product_line', values.productLineId);
    if (line.manufacturerId !== manufacturerId) {
      throw new CoreError('validation_failed', msg('products.productLineBelongsDifferent'), {
        fields: { productLineId: ['belongs to another manufacturer'] },
      });
    }
  }
}

function checkAttributes(category: (typeof CATEGORIES)[number], attributes: unknown): Record<string, unknown> {
  return parseInput(PRODUCT_ATTRIBUTES[category], attributes ?? {}) as Record<string, unknown>;
}

/** Live products with the same manufacturer and catalog number (excluding one id). */
export function findPossibleDuplicates(
  db: Db,
  collectionId: string,
  manufacturerId: string | null,
  catalogNumberNorm: string | null,
  exceptId?: string,
): string[] {
  if (!manufacturerId || !catalogNumberNorm) return [];
  const where: SQL[] = [
    eq(products.collectionId, collectionId),
    eq(products.manufacturerId, manufacturerId),
    eq(products.catalogNumberNorm, catalogNumberNorm),
    isNull(products.deletedAt),
  ];
  if (exceptId) where.push(ne(products.id, exceptId));
  return db
    .select({ id: products.id })
    .from(products)
    .where(and(...where))
    .all()
    .map((r) => r.id);
}

function duplicateWarnings(db: Db, row: ProductRow): Warning[] {
  const dupes = findPossibleDuplicates(db, row.collectionId, row.manufacturerId, row.catalogNumberNorm, row.id);
  return dupes.length > 0
    ? [
        {
          code: 'possible_duplicate',
          message: messageText('products.sameCatalogNumber'),
          productIds: dupes,
        },
      ]
    : [];
}

// --- Reading ------------------------------------------------------------------------

export function getProduct(db: Db, collectionId: string, productId: string): ProductView {
  const row = db
    .select()
    .from(products)
    .where(and(eq(products.id, productId), eq(products.collectionId, collectionId)))
    .get();
  if (!row) throw new CoreError('not_found', msg('products.suchProductCollection'), { productId });
  const identifiers = db
    .select()
    .from(productIdentifiers)
    .where(eq(productIdentifiers.productId, productId))
    .orderBy(asc(productIdentifiers.createdAt))
    .all();
  const contentRows = db
    .select({
      childProductId: productContents.childProductId,
      quantity: productContents.quantity,
      position: productContents.position,
      childName: products.name,
      childCategory: products.category,
    })
    .from(productContents)
    .innerJoin(products, eq(products.id, productContents.childProductId))
    .where(eq(productContents.parentProductId, productId))
    .orderBy(asc(productContents.position))
    .all();
  return { ...row, identifiers, contents: contentRows };
}

function getLiveProduct(db: Db, collectionId: string, productId: string): ProductView {
  const p = getProduct(db, collectionId, productId);
  if (p.deletedAt !== null) throw new CoreError('not_found', msg('products.productTrash'), { productId });
  return p;
}

export interface ProductListOptions {
  category?: (typeof CATEGORIES)[number];
  manufacturerId?: string;
  catalogNumber?: string;
  limit?: number;
  offset?: number;
}

export function listProducts(db: Db, collectionId: string, opts: ProductListOptions = {}): ProductRow[] {
  const where: SQL[] = [eq(products.collectionId, collectionId), isNull(products.deletedAt)];
  if (opts.category) where.push(eq(products.category, opts.category));
  if (opts.manufacturerId) where.push(eq(products.manufacturerId, opts.manufacturerId));
  const norm = normalizeCatalogNumber(opts.catalogNumber);
  if (norm) where.push(eq(products.catalogNumberNorm, norm));
  return db
    .select()
    .from(products)
    .where(and(...where))
    .orderBy(asc(products.name))
    .limit(Math.min(opts.limit ?? 200, 1000))
    .offset(opts.offset ?? 0)
    .all();
}

/** Products whose barcode matches (a scan). Several may match: manufacturers reuse UPCs. */
export function findProductsByBarcode(db: Db, collectionId: string, value: string): ProductRow[] {
  const norms = [...new Set([normalizeIdentifier('upc', value), normalizeIdentifier('mfr_sku', value)])].filter(
    (n): n is string => n !== null,
  );
  if (norms.length === 0) return [];
  const ids = db
    .select({ productId: productIdentifiers.productId })
    .from(productIdentifiers)
    .where(and(eq(productIdentifiers.collectionId, collectionId), inArray(productIdentifiers.valueNorm, norms)))
    .all()
    .map((r) => r.productId);
  if (ids.length === 0) return [];
  return db
    .select()
    .from(products)
    .where(and(inArray(products.id, [...new Set(ids)]), isNull(products.deletedAt)))
    .all();
}

// --- Writing ------------------------------------------------------------------------

export function createProduct(db: Db, ctx: Context, input: unknown): { product: ProductView; warnings: Warning[] } {
  const data = parseInput(CreateProduct, input);
  const attributes = checkAttributes(data.category, data.attributes);
  checkProductLinks(db, ctx, data, data.manufacturerId ?? null);
  const row = db.transaction((tx) => {
    const inserted = tx
      .insert(products)
      .values({
        ...toColumns(data),
        attributes,
        category: data.category,
        name: data.name,
        collectionId: ctx.collectionId,
        createdBy: ctx.actor.userId ?? null,
      })
      .returning()
      .get();
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'create',
      targetType: 'products',
      targetId: inserted.id,
      changes: { name: [null, inserted.name] },
    });
    return inserted;
  });
  return { product: getProduct(db, ctx.collectionId, row.id), warnings: duplicateWarnings(db, row) };
}

export function updateProduct(
  db: Db,
  ctx: Context,
  productId: string,
  input: unknown,
): { product: ProductView; warnings: Warning[] } {
  const { version, ...patch } = parseInput(UpdateProduct, input);
  const before = getLiveProduct(db, ctx.collectionId, productId);
  checkVersion(before.version, version);
  const category = patch.category ?? before.category;
  const columns = toColumns(patch);
  if (patch.attributes !== undefined || patch.category !== undefined) {
    columns.attributes = checkAttributes(category, patch.attributes ?? before.attributes);
  }
  const manufacturerId = patch.manufacturerId !== undefined ? patch.manufacturerId : before.manufacturerId;
  checkProductLinks(
    db,
    ctx,
    {
      ...patch,
      productLineId: patch.productLineId !== undefined ? patch.productLineId : before.productLineId,
      trackSystemId: patch.trackSystemId !== undefined ? patch.trackSystemId : before.trackSystemId,
    },
    manufacturerId,
  );
  if (patch.piecesPerPack !== undefined && patch.piecesPerPack !== before.piecesPerPack) {
    checkPiecesPerPack(db, before, patch.piecesPerPack);
  }
  if (category !== before.category) {
    // Recategorizing must keep variety packs valid both ways (Codex review of 3a91fd8): this
    // product's own contents, and any track variety pack it is a piece of.
    checkVarietyPack(
      category,
      patch.piecesPerPack ?? before.piecesPerPack,
      before.contents.map((c) => c.childCategory),
    );
    const inTrackPack = db
      .select({ id: productContents.id })
      .from(productContents)
      .innerJoin(products, eq(products.id, productContents.parentProductId))
      .where(and(eq(productContents.childProductId, productId), eq(products.category, 'track')))
      .get();
    if (inTrackPack && category !== 'track') {
      throw new CoreError('validation_failed', msg('products.varietyPackHoldsTrack'));
    }
  }
  const after = db.transaction((tx) => {
    const updated = tx
      .update(products)
      .set({ ...columns, version: before.version + 1 })
      .where(eq(products.id, productId))
      .returning()
      .get();
    const changes: Record<string, [unknown, unknown]> = {};
    for (const key of Object.keys(columns)) {
      const k = key as keyof ProductRow;
      if (JSON.stringify(before[k]) !== JSON.stringify(updated[k])) changes[key] = [before[k], updated[k]];
    }
    if (Object.keys(changes).length > 0) {
      writeAudit(tx as unknown as Db, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: 'products',
        targetId: productId,
        changes,
      });
    }
    return updated;
  });
  reindexProductItems(db, productId);
  return { product: getProduct(db, ctx.collectionId, productId), warnings: duplicateWarnings(db, after) };
}

export function deleteProduct(db: Db, ctx: Context, productId: string): void {
  const before = getLiveProduct(db, ctx.collectionId, productId);
  db.transaction((tx) => {
    tx.update(products)
      .set({ deletedAt: Date.now(), version: before.version + 1 })
      .where(eq(products.id, productId))
      .run();
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'delete',
      targetType: 'products',
      targetId: productId,
    });
  });
}

export function restoreProduct(db: Db, ctx: Context, productId: string): ProductView {
  const row = getProduct(db, ctx.collectionId, productId);
  if (row.deletedAt === null) return row;
  db.transaction((tx) => {
    tx.update(products)
      .set({ deletedAt: null, version: row.version + 1 })
      .where(eq(products.id, productId))
      .run();
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'restore',
      targetType: 'products',
      targetId: productId,
    });
  });
  return getProduct(db, ctx.collectionId, productId);
}

// --- Identifiers ---------------------------------------------------------------------

export const IdentifierInput = z.strictObject({
  kind: z.enum(IDENTIFIER_KINDS),
  value: requiredText(80),
  retailerId: id.nullable().optional(),
});

export function addIdentifier(
  db: Db,
  ctx: Context,
  productId: string,
  input: unknown,
): { identifier: IdentifierRow; warnings: Warning[] } {
  const data = parseInput(IdentifierInput, input);
  getLiveProduct(db, ctx.collectionId, productId);
  if (data.retailerId) checkReferenceLinks(db, ctx.collectionId, { retailerId: 'retailer' }, data);
  const valueNorm = normalizeIdentifier(data.kind, data.value);
  if (!valueNorm) {
    throw new CoreError('validation_failed', msg('products.identifierHasLettersDigits'), {
      fields: { value: ['empty'] },
    });
  }
  const existing = db
    .select()
    .from(productIdentifiers)
    .where(
      and(
        eq(productIdentifiers.productId, productId),
        eq(productIdentifiers.kind, data.kind),
        eq(productIdentifiers.valueNorm, valueNorm),
      ),
    )
    .get();
  const identifier =
    existing ??
    db.transaction((tx) => {
      const row = tx
        .insert(productIdentifiers)
        .values({
          collectionId: ctx.collectionId,
          productId,
          kind: data.kind,
          value: cleanText(data.value) ?? data.value,
          valueNorm,
          retailerId: data.retailerId ?? null,
        })
        .returning()
        .get();
      writeAudit(tx as unknown as Db, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: 'products',
        targetId: productId,
        changes: { [`identifier.${data.kind}`]: [null, row.value] },
      });
      return row;
    });
  if (!existing) reindexProductItems(db, productId);
  const others = db
    .select({ productId: productIdentifiers.productId })
    .from(productIdentifiers)
    .innerJoin(products, eq(products.id, productIdentifiers.productId))
    .where(
      and(
        eq(productIdentifiers.collectionId, ctx.collectionId),
        eq(productIdentifiers.valueNorm, valueNorm),
        ne(productIdentifiers.productId, productId),
        isNull(products.deletedAt),
      ),
    )
    .all()
    .map((r) => r.productId);
  const warnings: Warning[] =
    others.length > 0
      ? [{ code: 'shared_barcode', message: messageText('products.sharedBarcode'), productIds: [...new Set(others)] }]
      : [];
  return { identifier, warnings };
}

export function removeIdentifier(db: Db, ctx: Context, productId: string, identifierId: string): void {
  getLiveProduct(db, ctx.collectionId, productId);
  const row = db
    .select()
    .from(productIdentifiers)
    .where(and(eq(productIdentifiers.id, identifierId), eq(productIdentifiers.productId, productId)))
    .get();
  if (!row) throw new CoreError('not_found', msg('products.suchIdentifierProduct'));
  db.transaction((tx) => {
    tx.delete(productIdentifiers).where(eq(productIdentifiers.id, identifierId)).run();
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'products',
      targetId: productId,
      changes: { [`identifier.${row.kind}`]: [row.value, null] },
    });
  });
  reindexProductItems(db, productId);
}

// --- Pack contents ------------------------------------------------------------------

export const ContentsInput = z
  .array(z.strictObject({ childProductId: id, quantity: z.number().int().min(1).max(10_000).default(1) }))
  .max(200);

/** Every product reachable through contents from `start` (for loop detection). */
function descendants(db: Db, start: string): Set<string> {
  const seen = new Set<string>();
  const queue = [start];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    for (const row of db
      .select({ child: productContents.childProductId })
      .from(productContents)
      .where(eq(productContents.parentProductId, current))
      .all()) {
      if (!seen.has(row.child)) {
        seen.add(row.child);
        queue.push(row.child);
      }
    }
  }
  return seen;
}

/**
 * Counted track keeps sealed and opened packs whole (§13 2026-12-11): pieces per pack may only
 * change to a size that every lot's sealed and opened pieces still divide into, and a variety
 * pack (track with contents) is counted in packs, so its pieces per pack stays 1.
 */
function checkPiecesPerPack(db: Db, product: ProductView, piecesPerPack: number): void {
  if (product.category === 'track' && product.contents.length > 0 && piecesPerPack !== 1) {
    throw new CoreError('validation_failed', msg('products.varietyPackCountedInPacks'), {
      fields: { piecesPerPack: ['a variety pack is 1'] },
    });
  }
  const inPacks = db
    .select({
      pieces: sql<number>`sum(case when ${trackMovements.toBucket} in ('sealed', 'used_pack') then ${trackMovements.pieces} else 0 end)
        - sum(case when ${trackMovements.fromBucket} in ('sealed', 'used_pack') then ${trackMovements.pieces} else 0 end)`,
      sealed: sql<number>`sum(case when ${trackMovements.toBucket} = 'sealed' then ${trackMovements.pieces} else 0 end)
        - sum(case when ${trackMovements.fromBucket} = 'sealed' then ${trackMovements.pieces} else 0 end)`,
    })
    .from(trackMovements)
    .innerJoin(items, eq(items.id, trackMovements.itemId))
    .where(
      and(
        eq(items.productId, product.id),
        eq(items.trackingMode, 'lot'),
        or(
          inArray(trackMovements.toBucket, ['sealed', 'used_pack']),
          inArray(trackMovements.fromBucket, ['sealed', 'used_pack']),
        ),
      ),
    )
    .groupBy(trackMovements.itemId)
    .all();
  if (inPacks.some((r) => r.sealed % piecesPerPack !== 0 || (r.pieces - r.sealed) % piecesPerPack !== 0)) {
    throw new CoreError('validation_failed', msg('products.piecesPerPackSplitsPacks'), {
      fields: { piecesPerPack: ['sealed or opened packs would not stay whole'] },
    });
  }
}

/** A variety pack of track opens into each piece's own Track page row (§13 2026-12-11). */
function checkVarietyPack(category: string, piecesPerPack: number, childCategories: string[]): void {
  if (category !== 'track' || childCategories.length === 0) return;
  if (childCategories.some((c) => c !== 'track')) {
    throw new CoreError('validation_failed', msg('products.varietyPackHoldsTrack'));
  }
  if (piecesPerPack !== 1) {
    throw new CoreError('validation_failed', msg('products.varietyPackCountedInPacks'), {
      fields: { piecesPerPack: ['a variety pack is 1'] },
    });
  }
}

/** Replaces what a pack/set contains. */
export function setProductContents(
  db: Db,
  ctx: Context,
  productId: string,
  input: unknown,
  /** A collection transfer recreates what an older file holds, even a pack made before the rules. */
  opts: { asInFile?: boolean } = {},
): ProductView {
  const contents = parseInput(ContentsInput, input);
  getLiveProduct(db, ctx.collectionId, productId);
  const childIds = contents.map((c) => c.childProductId);
  if (new Set(childIds).size !== childIds.length) {
    throw new CoreError('validation_failed', msg('products.productListedTwiceUse'));
  }
  const parent = getProduct(db, ctx.collectionId, productId);
  const childCategories: string[] = [];
  for (const child of childIds) {
    if (child === productId) throw new CoreError('validation_failed', msg('products.productCannotContainItself'));
    childCategories.push(getLiveProduct(db, ctx.collectionId, child).category);
    if (descendants(db, child).has(productId)) {
      throw new CoreError('validation_failed', msg('products.wouldMakePackContain'));
    }
  }
  if (!opts.asInFile) checkVarietyPack(parent.category, parent.piecesPerPack, childCategories);
  db.transaction((tx) => {
    tx.delete(productContents).where(eq(productContents.parentProductId, productId)).run();
    contents.forEach((c, position) => {
      tx.insert(productContents)
        .values({
          collectionId: ctx.collectionId,
          parentProductId: productId,
          childProductId: c.childProductId,
          quantity: c.quantity,
          position,
        })
        .run();
    });
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'products',
      targetId: productId,
      changes: { contents: [null, contents] },
    });
  });
  return getProduct(db, ctx.collectionId, productId);
}
