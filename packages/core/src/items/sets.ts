// Sets (decided 2026-11-27): a starter set or any box that mixes locomotives, cars, track
// and a power pack. A set is a pack (see packs.ts) with three extras:
//
//  - Its contents are remembered on the set's product, so adding the same set again fills
//    them in. New rows become child products ("Coach 2123 from set 10-030") with the set's
//    manufacturer and scale.
//  - Track in a set is not a pack child: its pieces go to the Track page lots (one per
//    track product, created if needed) the first time the set becomes owned, as a
//    `purchase` movement into loose. Track carries no share of the set's cost.
//  - The set has no category of its own: it takes its main piece's (a locomotive if there
//    is one). Packs are never counted or valued, so this only decides where it is listed.

import type { Db } from '@railtally/db';
import { itemEvents } from '@railtally/db/schema';
import { CATEGORIES, type Category } from '@railtally/shared';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { type Context, id } from '../common.ts';
import { CoreError } from '../errors.ts';
import { normalizeCode } from '../normalize.ts';
import {
  createProduct,
  findPossibleDuplicates,
  getProduct,
  type ProductView,
  setProductContents,
} from '../products/service.ts';
import { addPiecesToLot } from '../track/service.ts';
import { parseInput, reportingMark, requiredText, text } from '../validation.ts';
import { createPack, getPack, type PackView } from './packs.ts';
import { CreateItem } from './schemas.ts';
import { createItem, deleteItem, getItem, type ItemWriteOptions } from './service.ts';

const MAX_ROWS = 100;

const Row = z
  .strictObject({
    /** An existing product (a track piece you already have, say). */
    productId: id.optional(),
    category: z.enum(CATEGORIES).optional(),
    name: text(200).optional(),
    catalogNumber: text(80).nullable().optional(),
    roadNameId: id.nullable().optional(),
    roadNumber: text(40).nullable().optional(),
    reportingMark: reportingMark.nullable().optional(),
    /** How many (for track: pieces). */
    quantity: z.number().int().min(1).max(500).default(1),
    /** Share of the set's cost for each one. Ignored for track. */
    costWeight: z.number().int().min(0).max(1_000_000).optional(),
  })
  .refine((r) => r.productId || (r.category && r.name), {
    message: 'pick a product, or give a type and a name',
    path: ['name'],
  });

const NewSetProduct = z.strictObject({
  name: requiredText(200),
  manufacturerId: id.nullable().optional(),
  catalogNumber: text(80).nullable().optional(),
  scaleId: id.nullable().optional(),
});

const CreateSet = z
  .strictObject({
    /** A set product you already have. Its saved contents are used when `contents` is left out. */
    productId: id.optional(),
    product: NewSetProduct.optional(),
    contents: z.array(Row).max(MAX_ROWS).optional(),
    /** Cost shares for saved contents, in their order (non-track rows only). */
    costWeights: z.array(z.number().int().min(0).max(1_000_000)).max(MAX_ROWS).optional(),
    /** The set item itself: status, date, price paid, location… */
    item: CreateItem.pick({
      status: true,
      acquisitionType: true,
      acquired: true,
      costStatus: true,
      pricePaid: true,
      locationId: true,
      eta: true,
      notes: true,
    }).default({}),
  })
  .refine((s) => (s.productId === undefined) !== (s.product === undefined), {
    message: 'pick a saved set or describe a new one',
    path: ['productId'],
  });

/** Default cost shares: a locomotive counts as three cars. */
export function defaultSetWeight(category: Category): number {
  return category === 'locomotive' ? 3 : 1;
}

/** The set's own category: its main piece's. */
function setCategory(categories: Category[]): Category {
  if (categories.includes('locomotive')) return 'locomotive';
  const other = categories.find((c) => c !== 'track');
  return other ?? 'track';
}

export interface SetView extends PackView {
  /** The items in the set with their names, in order. */
  pieces: {
    itemId: string;
    name: string;
    category: Category;
    status: string;
    roadNameId: string | null;
    roadNumber: string | null;
    costWeight: number;
  }[];
  /** Track in the set, by product, in pieces. */
  track: { productId: string; name: string; pieces: number }[];
  /** True once the set's track has gone to the Track page. */
  trackAdded: boolean;
}

/** Creates a set: product (with remembered contents), pack item and children, and track. */
export function createSet(db: Db, ctx: Context, input: unknown, opts: ItemWriteOptions = {}): SetView {
  const data = parseInput(CreateSet, input);

  const packId = db.transaction((tx) => {
    const t = tx as unknown as Db;
    let product = data.productId ? getProduct(t, ctx.collectionId, data.productId) : null;
    if (product && product.deletedAt !== null) {
      throw new CoreError('not_found', 'That set is in the trash.', { productId: product.id });
    }

    // What the set holds, as products.
    let contents: { productId: string; category: Category; quantity: number; costWeight?: number }[];
    if (data.contents && data.contents.length > 0) {
      if (product && product.contents.length > 0) {
        throw new CoreError('validation_failed', "This set's contents are already saved; leave them out.", {
          fields: { contents: ['already saved'] },
        });
      }
      const rowCategories = data.contents.map(
        (r) => r.category ?? getProduct(t, ctx.collectionId, r.productId as string).category,
      );
      if (!product) {
        const p = data.product as z.infer<typeof NewSetProduct>;
        product = createProduct(t, ctx, {
          category: setCategory(rowCategories),
          name: p.name,
          manufacturerId: p.manufacturerId ?? null,
          catalogNumber: p.catalogNumber ?? null,
          scaleId: p.scaleId ?? null,
        }).product;
      }
      const setProduct = product;
      contents = data.contents.map((r, i) => {
        const category = rowCategories[i] as Category;
        return {
          productId: r.productId ?? childProduct(t, ctx, setProduct, { ...r, category }),
          category,
          quantity: r.quantity,
          costWeight: r.costWeight,
        };
      });
      // Remember them on the set's product (the same product twice adds up).
      const merged = new Map<string, number>();
      for (const c of contents) merged.set(c.productId, (merged.get(c.productId) ?? 0) + c.quantity);
      setProductContents(
        t,
        ctx,
        setProduct.id,
        [...merged].map(([childProductId, quantity]) => ({ childProductId, quantity })),
      );
    } else {
      if (!product || product.contents.length === 0) {
        throw new CoreError('validation_failed', "List what's in the set.", {
          fields: { contents: ['required'] },
        });
      }
      const weights = data.costWeights ?? [];
      let k = 0;
      contents = product.contents.map((c) => {
        const category = c.childCategory;
        const costWeight = category === 'track' ? undefined : weights[k++];
        return { productId: c.childProductId, category, quantity: c.quantity, costWeight };
      });
    }

    const pieces = contents.filter((c) => c.category !== 'track');
    if (pieces.length === 0) {
      throw new CoreError(
        'validation_failed',
        'A set needs at least one locomotive, car or other item. A box of only track belongs on the Track page.',
        { fields: { contents: ['only track'] } },
      );
    }
    const { pack } = createPack(
      t,
      ctx,
      {
        ...data.item,
        productId: product.id,
        category: product.category,
        children: pieces.map((c) => ({
          productId: c.productId,
          quantity: c.quantity,
          costWeight: c.costWeight ?? defaultSetWeight(c.category),
        })),
      },
      opts,
    );
    if (pack.status === 'owned') addSetTrack(t, ctx, pack.id, pack.acquiredOn ?? today());
    return pack.id;
  });
  return getSet(db, ctx.collectionId, packId);
}

function childProduct(
  db: Db,
  ctx: Context,
  set: { name: string; manufacturerId: string | null; scaleId: string | null },
  r: z.infer<typeof Row> & { category: Category },
): string {
  // Track you already have keeps its own product, so its pieces join the same lot.
  if (r.category === 'track') {
    const same = findPossibleDuplicates(db, ctx.collectionId, set.manufacturerId, normalizeCode(r.catalogNumber));
    for (const productId of same) {
      if (getProduct(db, ctx.collectionId, productId).category === 'track') return productId;
    }
  }
  return createProduct(db, ctx, {
    category: r.category,
    name: r.name,
    manufacturerId: set.manufacturerId,
    scaleId: set.scaleId,
    catalogNumber: r.catalogNumber ?? null,
    factoryRoadNameId: r.roadNameId ?? null,
    factoryRoadNumber: r.roadNumber ?? null,
    factoryReportingMark: r.reportingMark ?? null,
    description: `From set: ${set.name}`,
  }).product.id;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function trackOf(db: Db, collectionId: string, productId: string | null) {
  if (!productId) return [];
  return getProduct(db, collectionId, productId)
    .contents.map((c) => ({ c, p: getProduct(db, collectionId, c.childProductId) }))
    .filter(({ p }) => p.category === 'track')
    .map(({ c, p }) => ({ productId: p.id, name: p.name, pieces: c.quantity }));
}

/** Has this set ever been owned? (Its track went to the Track page then.) */
export function setWasOwned(db: Db, packId: string): boolean {
  return !!db
    .select({ id: itemEvents.id })
    .from(itemEvents)
    .where(and(eq(itemEvents.itemId, packId), eq(itemEvents.kind, 'status'), eq(itemEvents.toStatus, 'owned')))
    .get();
}

/**
 * Adds the set's track pieces to the Track page lots. Called when a set is created owned,
 * and when it first becomes owned (changeItemStatus checks setWasOwned before the change).
 */
export function addSetTrack(db: Db, ctx: Context, packId: string, occurredOn: string): void {
  const pack = getItem(db, ctx.collectionId, packId);
  const name = pack.name ?? (pack.productId ? getProduct(db, ctx.collectionId, pack.productId).name : 'a set');
  for (const t of trackOf(db, ctx.collectionId, pack.productId)) {
    addPiecesToLot(db, ctx, t.productId, { pieces: t.pieces, occurredOn, note: `From set: ${name}` });
  }
}

export function getSet(db: Db, collectionId: string, packId: string): SetView {
  const view = getPack(db, collectionId, packId);
  const names = new Map<string, string>();
  const nameOf = (productId: string | null) => {
    if (!productId) return null;
    if (!names.has(productId)) names.set(productId, getProduct(db, collectionId, productId).name);
    return names.get(productId) ?? null;
  };
  return {
    ...view,
    pieces: view.children.map((c) => ({
      itemId: c.id,
      name: c.name ?? nameOf(c.productId) ?? 'Unnamed item',
      category: c.category,
      status: c.status,
      roadNameId: c.currentRoadNameId,
      roadNumber: c.currentRoadNumber,
      costWeight: c.costWeight,
    })),
    track: trackOf(db, collectionId, view.pack.productId),
    trackAdded: view.pack.status === 'owned' || setWasOwned(db, packId),
  };
}

// --- Changing a set after it's made (decided 2026-11-27) ------------------------------

const AddToSet = z.strictObject({
  contents: z.array(Row).min(1).max(MAX_ROWS),
  /** Also change the contents remembered for next time (default yes). */
  updateSaved: z.boolean().default(true),
});

const RemoveFromSet = z
  .strictObject({
    /** An item in the set: it goes to the trash. */
    itemId: id.optional(),
    /** Track in the set: only the saved contents change (fix counts on the Track page). */
    trackProductId: id.optional(),
    updateSaved: z.boolean().default(true),
  })
  .refine((r) => (r.itemId === undefined) !== (r.trackProductId === undefined), {
    message: 'pick an item or a track piece',
    path: ['itemId'],
  });

function liveSet(db: Db, collectionId: string, packId: string): SetView {
  const set = getSet(db, collectionId, packId);
  if (set.pack.deletedAt !== null) throw new CoreError('not_found', 'That set is in the trash.', { itemId: packId });
  return set;
}

/** Changes how many of a child product the set's saved contents hold (0 removes it). */
function adjustSaved(db: Db, ctx: Context, set: ProductView, changes: Map<string, number>): void {
  const next = new Map(set.contents.map((c) => [c.childProductId, c.quantity]));
  for (const [productId, delta] of changes) next.set(productId, (next.get(productId) ?? 0) + delta);
  setProductContents(
    db,
    ctx,
    set.id,
    [...next].filter(([, q]) => q > 0).map(([childProductId, quantity]) => ({ childProductId, quantity })),
  );
}

/** Adds items (and track) to a set that already exists. */
export function addToSet(db: Db, ctx: Context, packId: string, input: unknown, opts: ItemWriteOptions = {}): SetView {
  const data = parseInput(AddToSet, input);
  const { pack } = liveSet(db, ctx.collectionId, packId);
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    const setProduct = pack.productId ? getProduct(t, ctx.collectionId, pack.productId) : null;
    const owner = setProduct ?? { name: pack.name ?? 'set', manufacturerId: null, scaleId: null };
    const saved = new Map<string, number>();
    const occurredOn = today();
    for (const r of data.contents) {
      const category = r.category ?? getProduct(t, ctx.collectionId, r.productId as string).category;
      const productId = r.productId ?? childProduct(t, ctx, owner, { ...r, category });
      saved.set(productId, (saved.get(productId) ?? 0) + r.quantity);
      if (category === 'track') {
        if (setWasOwned(t, packId)) {
          addPiecesToLot(t, ctx, productId, { pieces: r.quantity, occurredOn, note: `From set: ${owner.name}` });
        }
        continue;
      }
      for (let n = 0; n < r.quantity; n++) {
        createItem(
          t,
          ctx,
          {
            productId,
            status: pack.status,
            acquisitionType: pack.acquisitionType,
            acquired: pack.acquiredOn ? { on: pack.acquiredOn, precision: pack.acquiredPrecision ?? 'day' } : null,
            costStatus: pack.costStatus,
            locationId: pack.locationId,
            ownerMemberId: pack.ownerMemberId,
          },
          opts,
          { partOfItemId: pack.id, costWeight: r.costWeight ?? defaultSetWeight(category) },
        );
      }
    }
    if (data.updateSaved && setProduct) adjustSaved(t, ctx, setProduct, saved);
  });
  return getSet(db, ctx.collectionId, packId);
}

/** Takes an item (to the trash) or a track piece out of a set. */
export function removeFromSet(
  db: Db,
  ctx: Context,
  packId: string,
  input: unknown,
  opts: ItemWriteOptions = {},
): SetView {
  const data = parseInput(RemoveFromSet, input);
  const set = liveSet(db, ctx.collectionId, packId);
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    const setProduct = set.pack.productId ? getProduct(t, ctx.collectionId, set.pack.productId) : null;
    let productId: string | null;
    if (data.itemId) {
      const piece = set.children.find((c) => c.id === data.itemId);
      if (!piece) {
        throw new CoreError('validation_failed', 'That item is not in this set.', {
          fields: { itemId: [data.itemId] },
        });
      }
      if (set.children.length === 1) {
        throw new CoreError(
          'validation_failed',
          'A set needs at least one item. Move the whole set to the trash instead.',
          {
            fields: { itemId: ['last item'] },
          },
        );
      }
      deleteItem(t, ctx, piece.id, opts);
      productId = piece.productId;
      if (data.updateSaved && setProduct && productId) adjustSaved(t, ctx, setProduct, new Map([[productId, -1]]));
    } else {
      const track = set.track.find((x) => x.productId === data.trackProductId);
      if (!track || !setProduct) {
        throw new CoreError('validation_failed', 'That track is not in this set.', {
          fields: { trackProductId: [data.trackProductId as string] },
        });
      }
      adjustSaved(t, ctx, setProduct, new Map([[track.productId, -track.pieces]]));
    }
  });
  return getSet(db, ctx.collectionId, packId);
}
