// Draft orders (roadmap 4.7, decided 2026-11-27): Claude reads a store receipt or order email
// and creates a *draft* order through MCP. Nothing counts until the user approves it.
//
//  - Each line becomes a draft item (draft_source mcp), one per unit, built like a show quick
//    add: maker and road matched to the lists, a product when the maker matched (reused by
//    maker + catalog number), unmatched names kept in the notes. Prices live on the order's
//    lines, not on the items.
//  - The order's status is `draft`: it owes nothing and is left out of totals. A retailer
//    name that isn't in the list stays in the order notes for the user to pick.
//  - Approve: the order becomes complete (items owned, it has arrived) or open (items
//    preordered, still to come). Discard: the order and its draft items go to the trash.
//  - The receipt file is attached by the user on the order page (MCP can't reliably pass
//    the original file).

import type { Db } from '@railtally/db';
import { orders } from '@railtally/db/schema';
import { CATEGORIES } from '@railtally/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { createDraftItemFromText } from '../client-ops.ts';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { changeItemStatus, deleteItem, getItem } from '../items/service.ts';
import { msg, messageText as T } from '../messages.ts';
import { normalizeCode } from '../normalize.ts';
import type { CatalogProduct } from '../products/community.ts';
import { resolveReference } from '../reference/service.ts';
import { currencyCode, isoDate, parseInput, text } from '../validation.ts';
import { majorToMinor, minorDigits } from './cost.ts';
import { baseCurrencyOf, createOrder, deleteOrder, getOrder, type OrderView, updateOrder } from './service.ts';

const price = z.number().min(0).max(1_000_000);

const DraftLine = z.strictObject({
  category: z.enum(CATEGORIES).nullable().optional(),
  name: text(200).nullable().optional(),
  maker: text(200).nullable().optional(),
  catalogNumber: text(80).nullable().optional(),
  roadName: text(200).nullable().optional(),
  roadNumber: text(40).nullable().optional(),
  quantity: z.number().int().min(1).max(100).default(1),
  /** Price of one, in the order's currency (e.g. 39.99). */
  unitPrice: price.default(0),
});

/** The most items one draft order may make. */
export const MAX_DRAFT_PIECES = 500;

const DraftOrderInput = z
  .strictObject({
    retailer: text(200).nullable().optional(),
    orderNumber: text(80).nullable().optional(),
    orderedOn: isoDate,
    /** Defaults to the collection's currency. */
    currency: currencyCode.optional(),
    lines: z.array(DraftLine).min(1).max(200),
    shipping: price.optional(),
    tax: price.optional(),
    discount: price.optional(),
    /** What was charged in all; computed from the lines, shipping, tax and discount when left out. */
    total: price.optional(),
    notes: text(2000).nullable().optional(),
  })
  // Each one of a quantity becomes its own item and order line: 200 lines of 100 would be 20,000
  // drafts, past what an order holds (1000 lines). Refused up front (pre-beta review 2026-12-10).
  .refine((d) => d.lines.reduce((n, l) => n + l.quantity, 0) <= MAX_DRAFT_PIECES, {
    message: T('orders.draftTooManyPieces', { max: MAX_DRAFT_PIECES }),
    path: ['lines'],
  });

export interface DraftOrderResult {
  order: OrderView;
  itemIds: string[];
  /** Names that didn't match a list entry (kept in notes). */
  unmatched: { retailer?: string; makers: string[]; roadNames: string[] };
  /** For example: an order with the same order number already exists. */
  warnings: string[];
}

/**
 * `catalogs` (MCP): per line, in order, the community catalog product it leans on, if any
 * (products/catalog-draft.ts).
 */
export function createDraftOrder(
  db: Db,
  ctx: Context,
  input: unknown,
  catalogs: readonly (CatalogProduct | null)[] = [],
): DraftOrderResult {
  const d = parseInput(DraftOrderInput, input);
  const currency = d.currency ?? baseCurrencyOf(db, ctx.collectionId);
  const digits = minorDigits(currency);
  const minor = (n: number | undefined) => (n === undefined ? 0 : majorToMinor(n, digits));
  const warnings: string[] = [];
  const unmatched: DraftOrderResult['unmatched'] = { makers: [], roadNames: [] };

  const retailer = d.retailer ? resolveReference(db, ctx.collectionId, 'retailer', d.retailer) : null;
  if (d.retailer && !retailer) unmatched.retailer = d.retailer;
  if (d.orderNumber) {
    const norm = normalizeCode(d.orderNumber);
    const same = db
      .select({ id: orders.id, orderNumber: orders.orderNumber })
      .from(orders)
      .where(and(eq(orders.collectionId, ctx.collectionId), isNull(orders.deletedAt)))
      .all()
      .filter((o) => o.orderNumber && normalizeCode(o.orderNumber) === norm);
    if (same.length) warnings.push(T('orders.maybeDuplicate', { number: d.orderNumber }));
  }

  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const itemIds: string[] = [];
    const lines: { kind: 'item'; itemId: string; quantity: number; unitPriceMinor: number }[] = [];
    for (const [index, line] of d.lines.entries()) {
      const { quantity, unitPrice, ...fields } = line;
      for (let n = 0; n < quantity; n++) {
        const made = createDraftItemFromText(
          t,
          ctx,
          { ...fields, boughtOn: d.orderedOn, price: null, seller: null },
          { source: 'mcp', header: T('orders.draftItemHeader'), catalog: catalogs[index] ?? null },
        );
        if (!made.itemId) continue;
        itemIds.push(made.itemId);
        lines.push({ kind: 'item', itemId: made.itemId, quantity: 1, unitPriceMinor: minor(unitPrice) });
        if (made.unmatched?.maker && !unmatched.makers.includes(made.unmatched.maker)) {
          unmatched.makers.push(made.unmatched.maker);
        }
        if (made.unmatched?.roadName && !unmatched.roadNames.includes(made.unmatched.roadName)) {
          unmatched.roadNames.push(made.unmatched.roadName);
        }
      }
    }
    const subtotal = lines.reduce((a, l) => a + l.unitPriceMinor, 0);
    const shipping = minor(d.shipping);
    const tax = minor(d.tax);
    const discount = minor(d.discount);
    const total = d.total === undefined ? subtotal + shipping + tax - discount : minor(d.total);
    const notes = [
      T('orders.draftOrderNote'),
      unmatched.retailer ? T('orders.retailerNotInList', { retailer: unmatched.retailer }) : '',
      d.notes ?? '',
    ]
      .filter(Boolean)
      .join('\n');
    const order = createOrder(t, ctx, {
      status: 'draft',
      orderedOn: d.orderedOn,
      currency,
      retailerId: retailer?.id ?? null,
      orderNumber: d.orderNumber ?? null,
      subtotalMinor: subtotal,
      shippingMinor: shipping,
      taxMinor: tax,
      discountMinor: discount,
      totalMinor: Math.max(0, total),
      notes,
      lines,
    });
    return { order, itemIds, unmatched, warnings };
  });
}

function draftOrder(db: Db, collectionId: string, orderId: string): OrderView {
  const order = getOrder(db, collectionId, orderId);
  if (order.status !== 'draft') {
    throw new CoreError('validation_failed', msg('orders.orderDraft'), { orderId, status: order.status });
  }
  return order;
}

/** Approves a draft order: arrived → complete with its items owned; else open with them preordered. */
export function approveDraftOrder(db: Db, ctx: Context, orderId: string, input: unknown): OrderView {
  const { arrived } = parseInput(z.strictObject({ arrived: z.boolean() }), input);
  const order = draftOrder(db, ctx.collectionId, orderId);
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    updateOrder(
      t,
      ctx,
      orderId,
      { version: order.version, status: arrived ? 'complete' : 'open' },
      { approving: true },
    );
    for (const line of order.lines) {
      if (!line.itemId) continue;
      const item = getItem(t, ctx.collectionId, line.itemId);
      if (item.deletedAt !== null || item.status !== 'draft') continue;
      changeItemStatus(t, ctx, item.id, {
        to: arrived ? 'owned' : 'preordered',
        version: item.version,
        cascade: true,
        reason: T('orders.draftApproved'),
      });
    }
  });
  return getOrder(db, ctx.collectionId, orderId);
}

/** Throws a draft order away: it and its still-draft items go to the trash. */
export function discardDraftOrder(db: Db, ctx: Context, orderId: string): void {
  const order = draftOrder(db, ctx.collectionId, orderId);
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    for (const line of order.lines) {
      if (!line.itemId) continue;
      const item = getItem(t, ctx.collectionId, line.itemId);
      if (item.deletedAt === null && item.status === 'draft') deleteItem(t, ctx, item.id);
    }
    deleteOrder(t, ctx, orderId);
  });
}
