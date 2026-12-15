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
//  - quick_add_lot: several items bought together (decided 2026-11-27): one op, so the lot
//    arrives exactly once. Seller, date and photo are shared. Prices are either one per
//    item, or one price for the lot split by share (a locomotive 3, anything else 1, as
//    for sets; editable per row), largest remainder so the parts add up to what was paid.
//    The split is noted on each item.
//  - wishlist_bought: "Bought it" on a wishlist card. The wishlist item becomes a draft
//    (quick_add) with the price, date and seller. If it's no longer on the wishlist (bought
//    some other way meanwhile) nothing changes and the result says so.

import type { Db } from '@railtally/db';
import { clientOps, roadNames } from '@railtally/db/schema';
import { CATEGORIES } from '@railtally/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { type Context, id, money, splitByWeights } from './common.ts';
import { CoreError } from './errors.ts';
import { changeItemStatus, createItem, getItem, updateItem } from './items/service.ts';
import { defaultSetWeight } from './items/sets.ts';
import { messageText, msg } from './messages.ts';
import { normalizeCatalogNumber, normalizeCode } from './normalize.ts';
import { minorDigits } from './orders/cost.ts';
import { planCatalogDraft } from './products/catalog-draft.ts';
import type { CatalogProduct } from './products/community.ts';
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
  /** Scanned off the box: kept on the item to confirm at home (cases get swapped). */
  barcode: text(40).nullable().optional(),
});

const LotRow = QuickAdd.omit({ seller: true, boughtOn: true }).extend({
  /** Share of a lot's total (default by type: a locomotive 3, anything else 1, as for sets). */
  costWeight: z.number().int().min(0).max(1000).nullable().optional(),
});

const QuickAddLot = z.strictObject({
  items: z.array(LotRow).min(1).max(50),
  /** One price for all of them, split evenly; when set, row prices are ignored. */
  totalPrice: money.nullable().optional(),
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
  z.strictObject({ clientOpId: id, kind: z.literal('quick_add_lot'), data: QuickAddLot }),
  z.strictObject({ clientOpId: id, kind: z.literal('wishlist_bought'), data: WishlistBought }),
]);

export interface ClientOpResult {
  /** The item made or changed (the first one, for a lot). */
  itemId: string | null;
  /** Every item made, for a lot. */
  itemIds?: string[];
  /** True when this op had already been applied (a retry). */
  replayed: boolean;
  /**
   * When the op was first applied (server clock), the same on every retry: the phone tells from
   * it whether a show copy should have the item (Codex reviews of the W7 fixes).
   */
  appliedAt: number;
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

/** What a draft item is built from: a show quick add, or Claude (MCP). */
export type DraftItemInput = z.infer<typeof QuickAdd>;

/**
 * Makes one draft item from typed text: maker and road matched to the lists (unmatched names
 * go in the notes), a product when the maker matched. Shared by show-mode quick add and the
 * MCP write tools (decided 2026-11-27). With `catalog` (a community catalog product, MCP only):
 * the collection's copy of it is the draft's product, or its facts fill the blanks and a note
 * names it for linking when approving (products/catalog-draft.ts).
 */
export function createDraftItemFromText(
  db: Db,
  ctx: Context,
  d: DraftItemInput,
  opts: { source: 'quick_add' | 'mcp'; header: string; extraNotes?: string[]; catalog?: CatalogProduct | null },
): Omit<ClientOpResult, 'replayed' | 'appliedAt'> {
  if (!opts.catalog) return quickAdd(db, ctx, d, opts.extraNotes ?? [], opts);
  // A catalog product of another kind than the one typed can't be the draft's product, nor be
  // linked later: the draft is made as typed, and says so (Antigravity review T2).
  if (d.category && d.category !== opts.catalog.category) {
    const skipped = messageText('clientOps.catalogOtherCategory', {
      name: opts.catalog.name,
      category: opts.catalog.category.replace('_', ' '),
    });
    return quickAdd(db, ctx, d, [skipped, ...(opts.extraNotes ?? [])], opts);
  }
  const plan = planCatalogDraft(db, ctx.collectionId, d, opts.catalog);
  const link = plan.linkLater
    ? [messageText('clientOps.catalogLinkLater', plan.linkLater)]
    : [messageText('clientOps.catalogCopyUsed')];
  return quickAdd(db, ctx, { ...d, ...plan.fields }, [...link, ...(opts.extraNotes ?? [])], opts, plan.productId);
}

function quickAdd(
  db: Db,
  ctx: Context,
  d: z.infer<typeof QuickAdd>,
  extraNotes: string[] = [],
  opts: { source: 'quick_add' | 'mcp'; header: string } = {
    source: 'quick_add',
    header: messageText('clientOps.addedAtShow'),
  },
  /** The collection's copy of a community catalog product (createDraftItemFromText). */
  catalogCopyId: string | null = null,
): Omit<ClientOpResult, 'replayed' | 'appliedAt'> {
  const unmatched: ClientOpResult['unmatched'] = {};
  const makerId = d.maker ? (resolveReference(db, ctx.collectionId, 'manufacturer', d.maker)?.id ?? null) : null;
  if (d.maker && !makerId) unmatched.maker = d.maker;
  const roadId = d.roadName ? roadByNameOrMark(db, ctx.collectionId, d.roadName) : null;
  if (d.roadName && !roadId) unmatched.roadName = d.roadName;
  const category = d.category ?? 'rolling_stock';

  // A product when the maker matched (so the maker isn't lost); with a catalog number, one
  // you already have is reused. Claude (MCP) only ever reuses one: a new product would be live
  // catalog data made before the user approves anything (rule 11, Codex review #11), so the
  // maker and catalog number go in the draft's notes instead.
  const mayCreateProduct = opts.source !== 'mcp';
  let productId: string | null = catalogCopyId;
  if (makerId && !productId) {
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
    if (mayCreateProduct) {
      productId ??= createProduct(db, ctx, {
        category,
        name: d.name ?? d.catalogNumber ?? messageText('clientOps.showPurchase'),
        manufacturerId: makerId,
        catalogNumber: d.catalogNumber ?? null,
      }).product.id;
    }
  }
  const makerName = makerId && !productId ? (d.maker ?? null) : null;

  const notes = appendNote(null, [
    opts.header,
    d.seller ? messageText('clientOps.boughtFrom', { seller: d.seller }) : '',
    makerName ? messageText('clientOps.maker', { maker: makerName }) : '',
    !productId && d.catalogNumber ? messageText('clientOps.catalogNumber', { catalogNumber: d.catalogNumber }) : '',
    unmatched.maker ? messageText('clientOps.makerNotInList', { maker: unmatched.maker }) : '',
    unmatched.roadName ? messageText('clientOps.roadNotInList', { roadName: unmatched.roadName }) : '',
    d.barcode ? messageText('clientOps.boxBarcodeUnchecked', { barcode: d.barcode }) : '',
    ...extraNotes,
  ]);
  const item = createItem(db, ctx, {
    ...(productId ? { productId } : { category, name: d.name ?? null }),
    ...(productId && d.name ? { name: d.name } : {}),
    status: 'draft',
    draftSource: opts.source,
    acquisitionType: 'purchase',
    acquired: d.boughtOn ? { on: d.boughtOn, precision: 'day' } : null,
    pricePaid: d.price ?? null,
    ...(d.price ? { costStatus: 'paid' as const } : {}),
    deliveredRoadNameId: roadId,
    deliveredRoadNumber: d.roadNumber ?? null,
    boxBarcode: d.barcode ?? null,
    notes,
  });
  return { itemId: item.id, ...(Object.keys(unmatched).length ? { unmatched } : {}) };
}

/** "30.00 USD", "3000 JPY": what was paid, in the currency's own minor units. */
function lotPrice(m: { amountMinor: number; currency: string }): string {
  const digits = minorDigits(m.currency);
  return `${(m.amountMinor / 10 ** digits).toFixed(digits)} ${m.currency}`;
}

function quickAddLot(
  db: Db,
  ctx: Context,
  d: z.infer<typeof QuickAddLot>,
): Omit<ClientOpResult, 'replayed' | 'appliedAt'> {
  const n = d.items.length;
  const weights = d.items.map((r) => r.costWeight ?? defaultSetWeight(r.category ?? 'rolling_stock'));
  const even = weights.every((w) => w === weights[0]);
  const shares = d.totalPrice ? splitByWeights(d.totalPrice.amountMinor, weights) : null;
  const lotNote =
    d.totalPrice && n > 1
      ? messageText(even ? 'clientOps.lotSplitEvenly' : 'clientOps.lotSplitByShare', {
          count: n,
          price: lotPrice(d.totalPrice),
        })
      : n > 1
        ? messageText('clientOps.boughtWithOthers', { count: n - 1 })
        : '';
  const ids: string[] = [];
  const unmatched: NonNullable<ClientOpResult['unmatched']> = {};
  d.items.forEach((row, i) => {
    const price =
      shares && d.totalPrice ? { amountMinor: shares[i] ?? 0, currency: d.totalPrice.currency } : (row.price ?? null);
    const { costWeight: _share, ...fields } = row;
    const r = quickAdd(db, ctx, { ...fields, price, seller: d.seller, boughtOn: d.boughtOn }, lotNote ? [lotNote] : []);
    if (r.itemId) ids.push(r.itemId);
    Object.assign(unmatched, r.unmatched ?? {});
  });
  return { itemId: ids[0] ?? null, itemIds: ids, ...(Object.keys(unmatched).length ? { unmatched } : {}) };
}

function wishlistBought(
  db: Db,
  ctx: Context,
  d: z.infer<typeof WishlistBought>,
): Omit<ClientOpResult, 'replayed' | 'appliedAt'> {
  const before = getItem(db, ctx.collectionId, d.itemId);
  if (before.deletedAt !== null || before.status !== 'wishlist')
    return { itemId: before.id, skipped: 'not_on_wishlist' };
  const moved = changeItemStatus(db, ctx, before.id, {
    to: 'draft',
    version: before.version,
    draftSource: 'quick_add',
    ...(d.boughtOn ? { effectiveOn: d.boughtOn } : {}),
    reason: messageText('clientOps.boughtAtShow'),
  });
  updateItem(db, ctx, moved.id, {
    version: moved.version,
    acquisitionType: 'purchase',
    acquired: d.boughtOn ? { on: d.boughtOn, precision: 'day' } : null,
    pricePaid: d.price ?? null,
    ...(d.price ? { costStatus: 'paid' as const } : {}),
    notes: appendNote(moved.notes, [
      messageText('clientOps.boughtAtShowQuick'),
      d.seller ? messageText('clientOps.boughtFrom', { seller: d.seller }) : '',
    ]),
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
        throw new CoreError('validation_failed', msg('clientOps.operationIdWasAlready'), {
          clientOpId: op.clientOpId,
        });
      }
      return {
        ...(done.result as unknown as Omit<ClientOpResult, 'replayed' | 'appliedAt'>),
        replayed: true,
        appliedAt: done.appliedAt,
      };
    }
    const appliedAt = Date.now();
    const result =
      op.kind === 'quick_add'
        ? quickAdd(t, ctx, op.data)
        : op.kind === 'quick_add_lot'
          ? quickAddLot(t, ctx, op.data)
          : wishlistBought(t, ctx, op.data);
    t.insert(clientOps)
      .values({
        collectionId: ctx.collectionId,
        clientOpId: op.clientOpId,
        opKind: op.kind,
        result: result as unknown as Record<string, unknown>,
        appliedAt,
      })
      .run();
    return { ...result, replayed: false, appliedAt };
  });
}

/** A request the browser may send again after a lost reply: its id, and a hash of what it asked. */
export interface OnceRequest {
  id: string;
  fingerprint: string;
}

const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Runs a write once per request id (W12, Codex review of ac40968): a retry after a lost reply
 * (an order, a sale, a priced Bought) gets the first answer instead of recording it twice. The
 * id and the answer are kept in `client_ops`, beside show purchases, in the same transaction as
 * the write. The same id with other details is refused, never quietly taken as done. No id:
 * just runs.
 */
export function onceByRequest<T>(
  db: Db,
  ctx: Context,
  request: OnceRequest | undefined,
  kind: string,
  run: (db: Db) => T,
): T {
  if (!request) return run(db);
  if (!REQUEST_ID.test(request.id)) throw new CoreError('validation_failed', msg('clientOps.requestIdInvalid'));
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const done = t
      .select()
      .from(clientOps)
      .where(and(eq(clientOps.collectionId, ctx.collectionId), eq(clientOps.clientOpId, request.id)))
      .get();
    if (done) {
      const kept = done.result as { fingerprint?: unknown; response?: unknown };
      if (done.opKind !== kind || kept.fingerprint !== request.fingerprint) {
        // The first one was saved (its reply was lost, then the details changed): say which
        // record it made, so the page can open it rather than make another (Codex review of W12).
        const first = (kept.response as { id?: unknown } | null)?.id;
        throw new CoreError('validation_failed', msg('clientOps.requestReused'), {
          alreadySaved: true,
          ...(typeof first === 'string' ? { firstId: first } : {}),
        });
      }
      return kept.response as T;
    }
    const response = run(t);
    t.insert(clientOps)
      .values({
        collectionId: ctx.collectionId,
        clientOpId: request.id,
        opKind: kind,
        result: { fingerprint: request.fingerprint, response } as unknown as Record<string, unknown>,
        appliedAt: Date.now(),
      })
      .run();
    return response;
  });
}

/**
 * Importing a "Move or give away" items file: when this collection last took the same file
 * (by the hash of its package.json), or null. The same file twice would add every item twice;
 * the import page asks first (W12, Codex review of W3). Kept in `client_ops` too.
 */
export function transferFileImportedAt(db: Db, collectionId: string, fileHash: string): number | null {
  const row = db
    .select({ at: clientOps.appliedAt })
    .from(clientOps)
    .where(and(eq(clientOps.collectionId, collectionId), eq(clientOps.clientOpId, `transfer-file:${fileHash}`)))
    .get();
  return row?.at ?? null;
}

/**
 * Runs an items-file import and notes the file, in one transaction (see transferFileImportedAt).
 * The repeat check is in the same transaction, so two uploads of one file at once can't both
 * go in unasked (Codex review of W12): `again` is the person's "Import again".
 */
export function importTransferFileOnce<T>(
  db: Db,
  ctx: Context,
  fileHash: string,
  again: boolean,
  run: (db: Db) => T,
): { result: T } | { importedAt: number } {
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const before = transferFileImportedAt(t, ctx.collectionId, fileHash);
    if (before !== null && !again) return { importedAt: before };
    const result = run(t);
    const key = `transfer-file:${fileHash}`;
    t.delete(clientOps)
      .where(and(eq(clientOps.collectionId, ctx.collectionId), eq(clientOps.clientOpId, key)))
      .run();
    t.insert(clientOps)
      .values({
        collectionId: ctx.collectionId,
        clientOpId: key,
        opKind: 'transfer_file',
        result: {},
        appliedAt: Date.now(),
      })
      .run();
    return { result };
  });
}
