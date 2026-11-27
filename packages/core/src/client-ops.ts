// Offline outbox (roadmap 3.4, decided 2026-11-27): things done in show mode with no
// signal, sent when the phone is back online. Each op carries a UUIDv7 made on the phone;
// `client_ops` remembers it with its result, so a replay (a retry after a lost answer)
// returns the same result instead of creating a second item.
//
//  - quick_add: a purchase typed at the show. Becomes a draft (draft_source quick_add) to
//    review at home. Every field is optional. Maker and road names are typed offline, so
//    they're matched to the lists here (exact name, alias, or a road's reporting mark);
//    anything unmatched is kept in the notes for the review. The price is the item's price
//    paid (orders can be added at home).
//  - wishlist_bought: "Bought it" on a wishlist card. The wishlist item becomes a draft
//    (quick_add) with the price, date and seller. If it's no longer on the wishlist (bought
//    some other way meanwhile) nothing changes and the result says so.

import type { Db } from '@railtally/db';
import { clientOps, roadNames } from '@railtally/db/schema';
import { CATEGORIES } from '@railtally/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { type Context, id, money } from './common.ts';
import { CoreError } from './errors.ts';
import { changeItemStatus, createItem, getItem, updateItem } from './items/service.ts';
import { normalizeCatalogNumber, normalizeCode } from './normalize.ts';
import { createProduct, findPossibleDuplicates, getProduct } from './products/service.ts';
import { resolveReference } from './reference/service.ts';
import { isoDate, parseInput, text } from './validation.ts';

const QuickAdd = z.strictObject({
  category: z.enum(CATEGORIES).nullable().optional(),
  name: text(200).nullable().optional(),
  maker: text(200).nullable().optional(),
  catalogNumber: text(80).nullable().optional(),
  roadName: text(200).nullable().optional(),
  roadNumber: text(40).nullable().optional(),
  price: money.nullable().optional(),
  seller: text(200).nullable().optional(),
  boughtOn: isoDate.nullable().optional(),
});

const WishlistBought = z.strictObject({
  itemId: id,
  price: money.nullable().optional(),
  seller: text(200).nullable().optional(),
  boughtOn: isoDate.nullable().optional(),
});

const ClientOp = z.discriminatedUnion('kind', [
  z.strictObject({ clientOpId: id, kind: z.literal('quick_add'), data: QuickAdd }),
  z.strictObject({ clientOpId: id, kind: z.literal('wishlist_bought'), data: WishlistBought }),
]);

export interface ClientOpResult {
  itemId: string | null;
  /** True when this op had already been applied (a retry). */
  replayed: boolean;
  /** Why nothing changed, when nothing did. */
  skipped?: 'not_on_wishlist';
  /** Typed names that didn't match a list entry (kept in the item's notes). */
  unmatched?: { maker?: string; roadName?: string };
}

function roadByNameOrMark(db: Db, collectionId: string, typed: string) {
  const byName = resolveReference(db, collectionId, 'road_name', typed);
  if (byName) return byName.id;
  const mark = normalizeCode(typed)?.toUpperCase();
  if (!mark) return null;
  const row = db
    .select({ id: roadNames.id, mark: roadNames.reportingMark })
    .from(roadNames)
    .where(and(eq(roadNames.collectionId, collectionId), isNull(roadNames.deletedAt)))
    .all()
    .find((r) => r.mark && normalizeCode(r.mark)?.toUpperCase() === mark);
  return row?.id ?? null;
}

const appendNote = (notes: string | null, lines: string[]) =>
  [notes, ...lines].filter((x) => x?.trim()).join('\n') || null;

function quickAdd(db: Db, ctx: Context, d: z.infer<typeof QuickAdd>): Omit<ClientOpResult, 'replayed'> {
  const unmatched: ClientOpResult['unmatched'] = {};
  const makerId = d.maker ? (resolveReference(db, ctx.collectionId, 'manufacturer', d.maker)?.id ?? null) : null;
  if (d.maker && !makerId) unmatched.maker = d.maker;
  const roadId = d.roadName ? roadByNameOrMark(db, ctx.collectionId, d.roadName) : null;
  if (d.roadName && !roadId) unmatched.roadName = d.roadName;
  const category = d.category ?? 'rolling_stock';

  // A product when the maker matched (so the maker isn't lost); with a catalog number, one
  // you already have is reused.
  let productId: string | null = null;
  if (makerId) {
    if (d.catalogNumber) {
      for (const pid of findPossibleDuplicates(
        db,
        ctx.collectionId,
        makerId,
        normalizeCatalogNumber(d.catalogNumber),
      )) {
        if (getProduct(db, ctx.collectionId, pid).category === category) productId = pid;
      }
    }
    productId ??= createProduct(db, ctx, {
      category,
      name: d.name ?? d.catalogNumber ?? 'Show purchase',
      manufacturerId: makerId,
      catalogNumber: d.catalogNumber ?? null,
    }).product.id;
  }

  const notes = appendNote(null, [
    'Added at a show (quick add).',
    d.seller ? `Bought from: ${d.seller}` : '',
    !productId && d.catalogNumber ? `Catalog number: ${d.catalogNumber}` : '',
    unmatched.maker ? `Maker (not in your list yet): ${unmatched.maker}` : '',
    unmatched.roadName ? `Road name (not in your list yet): ${unmatched.roadName}` : '',
  ]);
  const item = createItem(db, ctx, {
    ...(productId ? { productId } : { category, name: d.name ?? null }),
    ...(productId && d.name ? { name: d.name } : {}),
    status: 'draft',
    draftSource: 'quick_add',
    acquisitionType: 'purchase',
    acquired: d.boughtOn ? { on: d.boughtOn, precision: 'day' } : null,
    pricePaid: d.price ?? null,
    ...(d.price ? { costStatus: 'paid' as const } : {}),
    deliveredRoadNameId: roadId,
    deliveredRoadNumber: d.roadNumber ?? null,
    notes,
  });
  return { itemId: item.id, ...(Object.keys(unmatched).length ? { unmatched } : {}) };
}

function wishlistBought(db: Db, ctx: Context, d: z.infer<typeof WishlistBought>): Omit<ClientOpResult, 'replayed'> {
  const before = getItem(db, ctx.collectionId, d.itemId);
  if (before.deletedAt !== null || before.status !== 'wishlist')
    return { itemId: before.id, skipped: 'not_on_wishlist' };
  const moved = changeItemStatus(db, ctx, before.id, {
    to: 'draft',
    version: before.version,
    draftSource: 'quick_add',
    ...(d.boughtOn ? { effectiveOn: d.boughtOn } : {}),
    reason: 'Bought at a show',
  });
  updateItem(db, ctx, moved.id, {
    version: moved.version,
    acquisitionType: 'purchase',
    acquired: d.boughtOn ? { on: d.boughtOn, precision: 'day' } : null,
    pricePaid: d.price ?? null,
    ...(d.price ? { costStatus: 'paid' as const } : {}),
    notes: appendNote(moved.notes, ['Bought at a show (quick add).', d.seller ? `Bought from: ${d.seller}` : '']),
  });
  return { itemId: moved.id };
}

/** Applies one outbox op, exactly once per client op id. */
export function applyClientOp(db: Db, ctx: Context, input: unknown): ClientOpResult {
  const op = parseInput(ClientOp, input);
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const done = t
      .select()
      .from(clientOps)
      .where(and(eq(clientOps.collectionId, ctx.collectionId), eq(clientOps.clientOpId, op.clientOpId)))
      .get();
    if (done) {
      if (done.opKind !== op.kind) {
        throw new CoreError('validation_failed', 'That operation id was already used for something else.', {
          clientOpId: op.clientOpId,
        });
      }
      return { ...(done.result as unknown as Omit<ClientOpResult, 'replayed'>), replayed: true };
    }
    const result = op.kind === 'quick_add' ? quickAdd(t, ctx, op.data) : wishlistBought(t, ctx, op.data);
    t.insert(clientOps)
      .values({
        collectionId: ctx.collectionId,
        clientOpId: op.clientOpId,
        opKind: op.kind,
        result: result as unknown as Record<string, unknown>,
        appliedAt: Date.now(),
      })
      .run();
    return { ...result, replayed: false };
  });
}
