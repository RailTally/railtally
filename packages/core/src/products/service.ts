// Products (roadmap 1.4): what manufacturers made, as delivered.
//
//  - Identity is manufacturer + normalized catalog number. It is deliberately NOT unique:
//    dirty imports and reused numbers exist, so likely duplicates come back as warnings.
//  - Barcodes live in product_identifiers (a product can have several; manufacturers
//    reuse UPCs, so a barcode is a lookup hint, not an identity).
//  - Pack contents say what a set or variety pack contains (used by packs and track lots).

import type { Db } from '@railtally/db';
import { items, orderLines, productContents, productIdentifiers, products, trackMovements } from '@railtally/db/schema';
import { CATEGORIES, type Category, IDENTIFIER_KINDS } from '@railtally/shared';
import { and, asc, eq, inArray, isNull, ne, or, type SQL } from 'drizzle-orm';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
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
import { trackOverrides } from './product-facts.ts';
import { carryRoadCorrection } from './road-correction.ts';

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
  /** A set's piece sold only in the set: no product number of its own (the maintainer, 2026-12-12). */
  soldOnlyInSet: z.boolean(),
  attributes: z.record(z.string(), z.unknown()),
};

/** A piece sold only in a set has no product number of its own: one or the other. */
function checkOwnNumber(soldOnlyInSet: boolean, catalogNumber: string | null | undefined): void {
  if (soldOnlyInSet && normalizeCatalogNumber(catalogNumber ?? null)) {
    throw new CoreError('validation_failed', msg('products.soldOnlyInSetHasNumber'), {
      fields: { catalogNumber: [messageText('products.soldOnlyInSetHasNumber')] },
    });
  }
}

/**
 * What a pack holds: existing products, or (in a track variety pack) new pieces created in the
 * same transaction with the pack's maker, scale and track system, so a refused save leaves no
 * stray pieces behind (Codex review of 20ec027).
 */
export const ContentsInput = z
  .array(
    z
      .strictObject({
        childProductId: id.optional(),
        newPiece: z.strictObject({ name: requiredText(200), catalogNumber: text(80).nullable().optional() }).optional(),
        quantity: z.number().int().min(1).max(10_000).default(1),
      })
      .refine((c) => (c.childProductId === undefined) !== (c.newPiece === undefined), {
        message: messageText('products.childOrNewPiece'),
        path: ['childProductId'],
      }),
  )
  .max(200);

export const CreateProduct = z.strictObject(FIELDS).partial().required({ category: true, name: true });
/**
 * A new product may bring what it holds, saved in the same transaction: a variety pack whose
 * contents are refused isn't left behind half made, so fixing them and saving again doesn't
 * make a second product (Antigravity review W2). Mirrors `contents` on update.
 */
const CreateProductWithContents = CreateProduct.extend({ contents: ContentsInput.optional() });
const UpdateProduct = z
  /**
   * `contents` saves what a pack holds with the rest, checked and written together: a variety
   * pack turned into a plain pack of 2 must not lose its contents when the new size is refused
   * (Codex review of fe176b8).
   */
  .strictObject({ version: z.number().int().positive(), ...FIELDS, contents: ContentsInput })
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
  const { contents, ...data } = parseInput(CreateProductWithContents, input);
  const attributes = checkAttributes(data.category, data.attributes);
  checkProductLinks(db, ctx, data, data.manufacturerId ?? null);
  checkOwnNumber(data.soldOnlyInSet ?? false, data.catalogNumber);
  // Checked like setProductContents, before anything is written. The product has no id yet, so
  // nothing can match it or hold it.
  const resolved = contents
    ? matchNewPieces(db, ctx, '', data.category, contents, {
        name: data.name,
        catalogNumber: data.catalogNumber ?? null,
        manufacturerId: data.manufacturerId ?? null,
        scaleId: data.scaleId ?? null,
        trackSystemId: data.trackSystemId ?? null,
      })
    : undefined;
  if (resolved) {
    const childCategories = checkContents(db, ctx, data.category, '', resolved);
    checkVarietyPack(data.category, data.piecesPerPack ?? 1, childCategories);
  }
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
    if (resolved && resolved.length > 0) writeContents(tx as unknown as Db, ctx, inserted.id, resolved);
    return inserted;
  });
  return { product: getProduct(db, ctx.collectionId, row.id), warnings: duplicateWarnings(db, row) };
}

/**
 * Saves a product. On a product copied from the community catalog, a changed catalog fact is
 * recorded in `local_overrides` (and taken out again when it goes back to the catalog's value);
 * any save forgets the last catalog lookup answer (docs/community-catalog.md §6.2).
 */
export function updateProduct(
  db: Db,
  ctx: Context,
  productId: string,
  input: unknown,
): { product: ProductView; warnings: Warning[]; correctedItemIds: string[] } {
  const { warnings, correctedItemIds } = trackOverrides(db, ctx, productId, (t) =>
    saveProduct(t, ctx, productId, input),
  );
  return { product: getProduct(db, ctx.collectionId, productId), warnings, correctedItemIds };
}

function saveProduct(
  db: Db,
  ctx: Context,
  productId: string,
  input: unknown,
): { warnings: Warning[]; correctedItemIds: string[] } {
  const { version, contents, ...patch } = parseInput(UpdateProduct, input);
  const before = getLiveProduct(db, ctx.collectionId, productId);
  checkVersion(before.version, version);
  const category = patch.category ?? before.category;
  const piecesPerPack = patch.piecesPerPack ?? before.piecesPerPack;
  checkOwnNumber(
    patch.soldOnlyInSet ?? before.soldOnlyInSet,
    patch.catalogNumber !== undefined ? patch.catalogNumber : before.catalogNumberRaw,
  );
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
  const orderTrackFixes =
    piecesPerPack !== before.piecesPerPack ? checkPiecesPerPack(db, productId, piecesPerPack) : [];
  // The pack as it will be saved, so typed pieces are matched against its new identity.
  const resolved = contents
    ? matchNewPieces(db, ctx, productId, category, contents, {
        name: patch.name ?? before.name,
        catalogNumber: patch.catalogNumber !== undefined ? patch.catalogNumber : before.catalogNumberRaw,
        manufacturerId,
        scaleId: patch.scaleId !== undefined ? patch.scaleId : before.scaleId,
        trackSystemId: patch.trackSystemId !== undefined ? patch.trackSystemId : before.trackSystemId,
      })
    : undefined;
  const childCategories = resolved
    ? checkContents(db, ctx, category, productId, resolved)
    : before.contents.map((c) => c.childCategory);
  // The product as it will be: its own contents (recategorized too, Codex review of 3a91fd8).
  if (contents || category !== before.category || piecesPerPack !== before.piecesPerPack) {
    checkVarietyPack(category, piecesPerPack, childCategories);
  }
  if (category !== before.category) {
    // ...and any track variety pack it is a piece of.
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
  let correctedItemIds: string[] = [];
  const after = db.transaction((tx) => {
    const updated = tx
      .update(products)
      .set({ ...columns, catalogLookup: null, catalogLookupAt: null, version: before.version + 1 })
      .where(eq(products.id, productId))
      .returning()
      .get();
    if (resolved) writeContents(tx as unknown as Db, ctx, productId, resolved);
    // A corrected road name/number/mark reaches the items still showing the old one.
    correctedItemIds = carryRoadCorrection(tx as unknown as Db, ctx, before, updated);
    applyOrderTrackFixes(tx as unknown as Db, ctx, orderTrackFixes);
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
  return { warnings: duplicateWarnings(db, after), correctedItemIds };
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
  return trackOverrides(db, ctx, productId, (t) => insertIdentifier(t, ctx, productId, input));
}

function insertIdentifier(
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
  trackOverrides(db, ctx, productId, (t) => deleteIdentifier(t, ctx, productId, identifierId));
}

function deleteIdentifier(db: Db, ctx: Context, productId: string, identifierId: string): void {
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
 * change to a size that every lot's sealed and opened pieces still divide into, per bucket and
 * flag (a pack moves whole from one of them; Codex review of fe176b8).
 */
function checkPiecesPerPack(db: Db, productId: string, piecesPerPack: number): OrderTrackFix[] {
  return packSizeFixes(db, eq(items.productId, productId), piecesPerPack);
}

/**
 * The same check for one lot whose catalog entry changes (so its pack size does too): its
 * sealed and opened pieces must divide into the new size (Antigravity review C3). Returns the
 * order-brought purchases to correct; apply them with applyOrderTrackFixes.
 */
export function checkLotPackSize(db: Db, itemId: string, piecesPerPack: number): OrderTrackFix[] {
  return packSizeFixes(db, eq(items.id, itemId), piecesPerPack);
}

/** Writes the corrected pieces of order-brought purchases (checkPiecesPerPack, checkLotPackSize). */
export function applyOrderTrackFixes(db: Db, ctx: Context, fixes: OrderTrackFix[]): void {
  for (const f of fixes) {
    db.update(trackMovements).set({ pieces: f.to }).where(eq(trackMovements.id, f.id)).run();
    writeAudit(db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'track_movements',
      targetId: f.id,
      changes: { pieces: [f.from, f.to] },
    });
  }
}

function packSizeFixes(db: Db, which: SQL, piecesPerPack: number): OrderTrackFix[] {
  const rows = db
    .select({
      id: trackMovements.id,
      itemId: trackMovements.itemId,
      fromBucket: trackMovements.fromBucket,
      fromFlag: trackMovements.fromFlag,
      toBucket: trackMovements.toBucket,
      toFlag: trackMovements.toFlag,
      pieces: trackMovements.pieces,
      reason: trackMovements.reason,
      lineQuantity: orderLines.quantity,
    })
    .from(trackMovements)
    .innerJoin(items, eq(items.id, trackMovements.itemId))
    // Only what an order brought (syncOrderTrack): a line that adds track, on the same lot.
    .leftJoin(
      orderLines,
      and(
        eq(orderLines.id, trackMovements.orderLineId),
        eq(orderLines.itemId, trackMovements.itemId),
        eq(orderLines.addsTrack, true),
        // Loose pieces were counted one by one: a pack size doesn't change them.
        eq(orderLines.arrivesLoose, false),
      ),
    )
    .where(
      and(
        which,
        eq(items.trackingMode, 'lot'),
        or(
          inArray(trackMovements.toBucket, ['sealed', 'used_pack']),
          inArray(trackMovements.fromBucket, ['sealed', 'used_pack']),
        ),
      ),
    )
    .all();
  // Packs a purchase order brought hold the new size too: the order said how many packs
  // (syncOrderTrack), so a corrected pack size changes the pieces they brought.
  const fixes: OrderTrackFix[] = [];
  const balance = new Map<string, number>();
  const add = (itemId: string, bucket: string | null, flag: string, n: number) => {
    if (bucket !== 'sealed' && bucket !== 'used_pack') return;
    const k = `${itemId}|${bucket}|${flag}`;
    balance.set(k, (balance.get(k) ?? 0) + n);
  };
  for (const r of rows) {
    let pieces = r.pieces;
    if (r.reason === 'purchase' && r.fromBucket === null && r.lineQuantity !== null) {
      pieces = r.lineQuantity * piecesPerPack;
      if (pieces !== r.pieces) fixes.push({ id: r.id, itemId: r.itemId, from: r.pieces, to: pieces });
    }
    add(r.itemId, r.toBucket, r.toFlag, pieces);
    add(r.itemId, r.fromBucket, r.fromFlag, -pieces);
  }
  if ([...balance.values()].some((n) => n < 0 || n % piecesPerPack !== 0)) {
    throw new CoreError('validation_failed', msg('products.piecesPerPackSplitsPacks'), {
      fields: { piecesPerPack: ['sealed or opened packs would not stay whole'] },
    });
  }
  return fixes;
}

export type OrderTrackFix = { id: string; itemId: string; from: number; to: number };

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
  const parent = getLiveProduct(db, ctx.collectionId, productId);
  const resolved = matchNewPieces(db, ctx, productId, parent.category, contents, {
    ...parent,
    catalogNumber: parent.catalogNumberRaw,
  });
  const childCategories = checkContents(db, ctx, parent.category, productId, resolved);
  if (!opts.asInFile) checkVarietyPack(parent.category, parent.piecesPerPack, childCategories);
  db.transaction((tx) => writeContents(tx as unknown as Db, ctx, productId, resolved));
  return getProduct(db, ctx.collectionId, productId);
}

type Contents = z.infer<typeof ContentsInput>;

/** No product twice, none in itself, no loops. Returns the children's categories. */
function checkContents(db: Db, ctx: Context, _category: string, productId: string, contents: Contents): string[] {
  const childIds = contents.flatMap((c) => (c.childProductId ? [c.childProductId] : []));
  const newKeys = contents.flatMap((c) => (c.newPiece ? [pieceKey(c.newPiece)] : []));
  if (new Set(childIds).size !== childIds.length || new Set(newKeys).size !== newKeys.length) {
    throw new CoreError('validation_failed', msg('products.productListedTwiceUse'));
  }
  const childCategories: string[] = [];
  for (const child of childIds) {
    if (child === productId) throw new CoreError('validation_failed', msg('products.productCannotContainItself'));
    childCategories.push(getLiveProduct(db, ctx.collectionId, child).category);
    if (descendants(db, child).has(productId)) {
      throw new CoreError('validation_failed', msg('products.wouldMakePackContain'));
    }
  }
  return [...childCategories, ...contents.filter((c) => c.newPiece).map(() => 'track')];
}

type NewPiece = { name: string; catalogNumber?: string | null };

/** How two new pieces (or a new piece and the pack) are the same piece: as the lookup sees it. */
function pieceKey(p: NewPiece): string {
  const norm = p.catalogNumber ? normalizeCatalogNumber(p.catalogNumber) : null;
  return norm ? `#${norm}` : `=${cleanText(p.name) ?? p.name}`;
}

/**
 * Turns each new piece that matches a live track product of the pack's maker, scale and track
 * system (same catalog number, or same name when it has none) into that product, so a retried
 * save doesn't make a second copy whose stock is counted apart (Codex review of aa32e3e). Runs
 * before the checks, so a match is checked like a picked product (review of f8c1a07).
 */
function matchNewPieces(
  db: Db,
  ctx: Context,
  packId: string,
  category: string,
  contents: Contents,
  pack: NewPiece & { manufacturerId: string | null; scaleId: string | null; trackSystemId: string | null },
): Contents {
  // On what was sent, before any match: whether a match exists mustn't change the answer.
  if (category !== 'track' && contents.some((c) => c.newPiece)) {
    throw new CoreError('validation_failed', msg('products.newPieceOnlyInTrack'));
  }
  const same = (column: AnySQLiteColumn, value: string | null) => (value ? eq(column, value) : isNull(column));
  return contents.map((c) => {
    if (!c.newPiece) return c;
    const norm = c.newPiece.catalogNumber ? normalizeCatalogNumber(c.newPiece.catalogNumber) : null;
    const found = db
      .select({ id: products.id })
      .from(products)
      .where(
        and(
          eq(products.collectionId, ctx.collectionId),
          isNull(products.deletedAt),
          eq(products.category, 'track'),
          ne(products.id, packId),
          same(products.manufacturerId, pack.manufacturerId),
          same(products.scaleId, pack.scaleId),
          same(products.trackSystemId, pack.trackSystemId),
          norm
            ? eq(products.catalogNumberNorm, norm)
            : eq(products.name, cleanText(c.newPiece.name) ?? c.newPiece.name),
        ),
      )
      .orderBy(asc(products.createdAt), asc(products.id))
      .get();
    if (found) return { childProductId: found.id, quantity: c.quantity };
    // No other piece matches: a new one typed as the pack itself (as it will be saved) would be
    // a copy of the pack (review of 9d8e713). A piece that shares the pack's code is found above
    // (catalog numbers may be reused; review of 51a1d8d).
    if (pieceKey(c.newPiece) === pieceKey(pack)) {
      throw new CoreError('validation_failed', msg('products.productCannotContainItself'));
    }
    return c;
  });
}

/** Call inside a transaction: new pieces are created here, then the list is written. */
function writeContents(db: Db, ctx: Context, productId: string, contents: Contents): void {
  const parent = getProduct(db, ctx.collectionId, productId);
  const resolved = contents.map((c) => ({
    quantity: c.quantity,
    childProductId:
      c.childProductId ??
      createProduct(db, ctx, {
        category: 'track',
        name: c.newPiece?.name,
        catalogNumber: c.newPiece?.catalogNumber ?? null,
        manufacturerId: parent.manufacturerId,
        scaleId: parent.scaleId,
        trackSystemId: parent.trackSystemId,
        piecesPerPack: 1,
      }).product.id,
  }));
  db.delete(productContents).where(eq(productContents.parentProductId, productId)).run();
  resolved.forEach((c, position) => {
    db.insert(productContents)
      .values({
        collectionId: ctx.collectionId,
        parentProductId: productId,
        childProductId: c.childProductId,
        quantity: c.quantity,
        position,
      })
      .run();
  });
  writeAudit(db, {
    collectionId: ctx.collectionId,
    actor: ctx.actor,
    action: 'update',
    targetType: 'products',
    targetId: productId,
    changes: { contents: [null, resolved] },
  });
}
