// Orders (roadmap 1.9): purchases and sales, their lines, and payments.
//
//  - Shipping, tax, fees, discount (and, on sales, your shipping cost) are split across the
//    lines with largest-remainder rounding: shipping evenly (or by price when the order says
//    so), tax, fees and discount by line price (allocateExtras). The split is stored on
//    each line (alloc_* columns) and rewritten whenever the order changes, so it always adds
//    up to the order exactly.
//  - The receipt's own numbers are kept as entered. When lines + extras don't add up to the
//    total, core returns a warning; it never "fixes" the total.
//  - An item can be on at most one live purchase and one live sale.
//  - Foreign currency (decided 2026-11-25): no rate tables. An order in another currency
//    is given `totalBaseMinor`, what it cost in the collection's base currency (the card
//    statement, or your own conversion for cash); core turns that into fx_rate_to_base.
//  - Sales (2.7): each sold line gets its share of the cash in hand (net received if known,
//    else price + shipping charged − fees − postage paid − discount; tax is passed through)
//    and a realized gain = that share in base currency − the item's cost (null when the
//    cost is unknown). recordSale creates the sale and marks the items sold; deleting a sale
//    puts its items back to owned, restoring it marks them sold again.
//  - Lines keep their ids across edits (send `id` to keep a line), because track
//    movements and modifications may point at them.

import type { Db } from '@railtally/db';
import {
  attachmentLinks,
  auditLog,
  collections,
  items,
  modifications,
  orderLines,
  orders,
  payments,
  products,
  retailers,
  trackMovements,
} from '@railtally/db/schema';
import {
  ALLOCATION_METHODS,
  type ITEM_STATUSES,
  ORDER_DIRECTIONS,
  ORDER_LINE_KINDS,
  ORDER_STATUSES,
  PAYMENT_KINDS,
} from '@railtally/shared';
import { and, asc, desc, eq, inArray, isNull, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { expectedOrderTotal } from '../amount.ts';
import { writeAudit } from '../audit.ts';
import { type Context, checkReferenceLinks, checkVersion, id, splitByWeights } from '../common.ts';
import { CoreError } from '../errors.ts';
import { loadsGoingAlong } from '../items/mounts.ts';
import { changeItemStatus, updateItem } from '../items/service.ts';
import { type Message, msg, messageText as T } from '../messages.ts';
import { getProduct } from '../products/service.ts';
import { reindexItems } from '../search.ts';
import { dropOrderLineTrack, recordTrackMovement, syncOrderTrack } from '../track/service.ts';
import { currencyCode, isoDate, parseInput, text } from '../validation.ts';
import { billItems, MADE_UP_BALANCE } from './billing.ts';
import { convertMinor, convertOrderParts, itemCost, lotCostOfPieces, minorDigits, packCostAtSale } from './cost.ts';
import { lineRefunds, orderRefunds } from './refunds.ts';

export type OrderRow = typeof orders.$inferSelect;
export type OrderLineRow = typeof orderLines.$inferSelect;
export type PaymentRow = typeof payments.$inferSelect;

export interface OrderWarning {
  code: 'subtotal_mismatch' | 'total_mismatch' | 'net_received_differs' | 'payment_other_currency';
  message: string;
  expected?: number;
  actual?: number;
}

export interface OrderLineView extends OrderLineRow {
  /** Line total + its share of shipping, tax and fees − its share of the discount. */
  costMinor: number;
  /** What the line cost after refunds, in base currency; null when a foreign order has no rate. */
  costBaseMinor: number | null;
  /** Sales: this line's share of the cash in hand (order currency). */
  proceedsMinor: number | null;
  /** Sales, item lines: proceeds in base currency − the item's cost. Null when unknown. */
  gainMinor: number | null;
  /** What is still owed on this line (order currency; see lineBalances). */
  balanceDueMinor: number;
  /** Refunds that came off this line's cost (order currency; see refunds.ts). costMinor is before them. */
  refundMinor: number;
  /** Paid so far on this line: its cost after refunds − what is still owed (purchases). */
  paidMinor: number;
  /** Item lines: the item's status now (a preordered item is still waiting). */
  itemStatus: (typeof ITEM_STATUSES)[number] | null;
  /**
   * Item lines: the item's own name, else its product's. Lets the order name an item the
   * item lists leave out, such as one in the trash.
   */
  itemName: string | null;
  /** Item lines: the item is in the trash (the order still lists it). */
  itemInTrash: boolean;
  /** The preorder order this line was moved from when it was billed here (billing.ts). */
  fromOrder: { id: string; orderNumber: string | null } | null;
}

/** A line that was preordered on this order and moved to the order that billed it. */
export interface BilledElsewhere {
  lineId: string;
  itemId: string | null;
  orderId: string;
  orderNumber: string | null;
  lineTotalMinor: number;
}

export interface OrderView extends OrderRow {
  lines: OrderLineView[];
  payments: PaymentRow[];
  linesTotalMinor: number;
  /** total − payments + refunds that gave back an overpayment, in the order's currency (see refunds.ts). */
  balanceDueMinor: number;
  /** Refunds that lowered what the order cost (the rest gave back an overpayment). */
  costRefundMinor: number;
  /** What the order cost after those refunds: total − costRefundMinor. */
  netTotalMinor: number;
  /** The total in the collection's base currency (same as total when the order is in base). Null when a foreign order has no rate. */
  totalBaseMinor: number | null;
  baseCurrency: string;
  /** Sales only: net_received if known, otherwise the calculated cash in hand. */
  netProceedsMinor: number | null;
  warnings: OrderWarning[];
  /** Items preordered on this order that were billed on another one. */
  billedElsewhere: BilledElsewhere[];
}

const MAX_AMOUNT = 1_000_000_000_000;
const amount = z.number().int().min(0).max(MAX_AMOUNT);

const LineInput = z
  .strictObject({
    id: id.optional(),
    kind: z.enum(ORDER_LINE_KINDS),
    itemId: id.nullable().optional(),
    productId: id.nullable().optional(),
    expenseCategoryId: id.nullable().optional(),
    description: text(500).nullable().optional(),
    quantity: z.number().int().min(1).max(100_000).default(1),
    unitPriceMinor: amount.default(0),
    /** Defaults to quantity × unit price. Give it when the line had its own discount. */
    lineTotalMinor: amount.optional(),
    /**
     * Counted track bought as loose pieces (a show lot): `quantity` is pieces and they arrive in
     * Loose (§13 2026-12-11, T4). Left out on an edit, a line keeps what it had.
     */
    arrivesLoose: z.boolean().optional(),
    /**
     * The line ships after the rest of the order (a preorder beside in-stock items): the order's
     * shipping skips it (§13 2026-12-18). Left out on a new purchase line, it is on when the item
     * is preordered; left out on an edit, a line keeps what it had.
     */
    shipsLater: z.boolean().optional(),
  })
  .refine((l) => l.lineTotalMinor !== undefined || l.quantity * l.unitPriceMinor <= MAX_AMOUNT, {
    // Past the largest amount, quantity × price also stops being exact in JavaScript (Codex review #43).
    message: 'quantity × unit price is too large',
    path: ['lineTotalMinor'],
  });

const ORDER_FIELDS = {
  direction: z.enum(ORDER_DIRECTIONS),
  retailerId: id.nullable(),
  orderNumber: text(80).nullable(),
  orderedOn: isoDate,
  status: z.enum(ORDER_STATUSES),
  currency: currencyCode,
  fxRateToBase: z.number().positive().max(1_000_000).nullable(),
  subtotalMinor: amount,
  shippingMinor: amount,
  taxMinor: amount,
  feesMinor: amount,
  discountMinor: amount,
  shippingCostMinor: amount,
  totalMinor: amount,
  netReceivedMinor: amount.nullable(),
  allocationMethod: z.enum(ALLOCATION_METHODS),
  notes: text(4000).nullable(),
  lines: z.array(LineInput).max(1000),
  /** Foreign-currency orders: what the total came to in base currency. Sets fxRateToBase. */
  totalBaseMinor: amount.nullable(),
};

const CreateOrder = z.strictObject(ORDER_FIELDS).partial().required({ orderedOn: true, currency: true });
const UpdateOrder = z
  .strictObject({ version: z.number().int().positive(), ...ORDER_FIELDS })
  .omit({ direction: true })
  .partial()
  .required({ version: true });

const PaymentInput = z.strictObject({
  kind: z.enum(PAYMENT_KINDS),
  paidOn: isoDate,
  /** At least one cent (decided 2026-12-08): no deposit is no payment, not a $0 one. */
  amountMinor: amount.min(1),
  currency: currencyCode.optional(),
  method: text(60).nullable().optional(),
  note: text(500).nullable().optional(),
  /** The shop's order number for this charge (a separate deposit order, for example). */
  reference: text(80).nullable().optional(),
  /** One of this order's files: the receipt for this payment. */
  receiptLinkId: id.nullable().optional(),
  /** The one line (item) of this order the payment is for, such as one preorder's deposit; null = the whole order. */
  orderLineId: id.nullable().optional(),
  /**
   * Money that wasn't the person's own (a gift card someone gave them): Reports → Spending leaves
   * it out. The item's cost and the order's balance stay as they are (§13 2026-12-21).
   */
  leftOutOfSpending: z.boolean().optional(),
  /**
   * A UUID the sender picks for this payment and sends again if it repeats the request: a
   * payment with the same one in this collection is not recorded twice (a reply lost on the way).
   */
  requestId: z.uuid().optional(),
});

/**
 * What an edit may change. The date and amount too since 2026-12-18 (the maintainer: imported
 * deposits got the import day, and a typo meant removing and adding again); kind and currency
 * stay as recorded. The amount follows the same rule as a new payment (at least one cent).
 */
const PaymentPatch = PaymentInput.pick({
  paidOn: true,
  amountMinor: true,
  method: true,
  note: true,
  reference: true,
  receiptLinkId: true,
  orderLineId: true,
  leftOutOfSpending: true,
}).partial();

/** A payment can be for one line of its own order only. */
function checkPaymentLine(db: Db, orderId: string, lineId: string | null | undefined): void {
  if (!lineId) return;
  const line = db
    .select({ id: orderLines.id })
    .from(orderLines)
    .where(and(eq(orderLines.id, lineId), eq(orderLines.orderId, orderId)))
    .get();
  if (!line) {
    throw new CoreError('validation_failed', msg('orders.paymentLineNotOnOrder'), {
      fields: { orderLineId: ['not on this order'] },
    });
  }
}

/** A payment's receipt must be a file on the same order. */
function checkReceiptLink(db: Db, orderId: string, linkId: string | null | undefined): void {
  if (!linkId) return;
  const link = db
    .select({ id: attachmentLinks.id })
    .from(attachmentLinks)
    .where(and(eq(attachmentLinks.id, linkId), eq(attachmentLinks.orderId, orderId)))
    .get();
  if (!link) {
    throw new CoreError('validation_failed', msg('orders.receiptIsnTOne'), {
      fields: { receiptLinkId: ['not on this order'] },
    });
  }
}

type LineIn = z.infer<typeof LineInput>;

// --- Calculations -------------------------------------------------------------------

/**
 * Each extra, its alloc_* column, and whether it follows the order's shipping choice. Shipping
 * also skips lines that ship later (a preorder beside in-stock items; §13 2026-12-18).
 * (decided 2026-12-18, maintainer): shipping is a cost of the whole parcel, so it is spread
 * evenly unless the order says by price (shipping that includes duty, which tracks value).
 * Tax, fees and discount are almost always a percentage of the price, so they are always split
 * by price.
 */
const EXTRAS = [
  ['shippingMinor', 'allocShippingMinor', 'shipping'],
  ['taxMinor', 'allocTaxMinor', 'price'],
  ['feesMinor', 'allocFeesMinor', 'price'],
  ['discountMinor', 'allocDiscountMinor', 'price'],
  ['shippingCostMinor', 'allocShippingCostMinor', 'shipping'],
] as const;

/**
 * The alloc_* values for each line (same order as `lines`). `allocationMethod` is how shipping
 * (and a sale's shipping cost) is spread, over the lines not shipping later; tax, fees and discount
 * always go by price over every line. When no line has a price, everything is spread evenly.
 */
export function allocateExtras(
  order: Pick<OrderRow, (typeof EXTRAS)[number][0] | 'allocationMethod'>,
  lines: (Pick<OrderLineRow, 'lineTotalMinor'> & { shipsLater?: boolean })[],
): Record<(typeof EXTRAS)[number][1], number>[] {
  const totals = lines.map((l) => l.lineTotalMinor);
  const even = lines.map(() => 1);
  const byPrice = totals.some((t) => t > 0) ? totals : even;
  // Shipping goes on the lines shipping now; when every line ships later, on all of them.
  const now = lines.some((l) => !l.shipsLater) ? lines.map((l) => !l.shipsLater) : lines.map(() => true);
  const evenNow = now.map((n) => (n ? 1 : 0));
  const priceNow = totals.map((t, i) => (now[i] ? t : 0));
  const shippingWeights = order.allocationMethod === 'by_price' && priceNow.some((t) => t > 0) ? priceNow : evenNow;
  const out = lines.map(() => ({
    allocShippingMinor: 0,
    allocTaxMinor: 0,
    allocFeesMinor: 0,
    allocDiscountMinor: 0,
    allocShippingCostMinor: 0,
  }));
  for (const [field, alloc, rule] of EXTRAS) {
    splitByWeights(order[field], rule === 'shipping' ? shippingWeights : byPrice).forEach((share, i) => {
      (out[i] as Record<string, number>)[alloc] = share;
    });
  }
  return out;
}

/**
 * What's still owed: total − payments + the refunds that gave back an overpayment (refunds
 * beyond that lower the order's cost instead; see refunds.ts). A complete or cancelled order with
 * no payments recorded counts as settled: most purchases are paid at once, and imported or
 * item-entered prices never record payments. Open orders owe their total until payments are
 * added. A draft (made by Claude, not approved yet) isn't a real purchase: nothing is owed.
 */
export function balanceDue(
  order: Pick<OrderRow, 'status' | 'totalMinor' | 'currency'>,
  pays: Pick<PaymentRow, 'kind' | 'amountMinor' | 'currency' | 'orderLineId'>[],
): number {
  return orderRefunds(order, pays).balanceMinor;
}

/**
 * What is still owed on each line (data-model §payments): its cost after refunds − payments
 * tied to it, then minus its share of the payments for the whole order, split in proportion to
 * what each line still owed. On an order where some lines ship later, the whole-order payments
 * pay off the lines shipping now first, and only what is left goes to the ones shipping later
 * (the maintainer, §13 2026-12-18). When the order owes nothing, no line does. Payments in another
 * currency are left out, as in the order's balance. Never below zero. (While something is owed,
 * every refund is a cost refund: an overpayment refund only happens on an order paid in full.)
 */
export function lineBalances(
  order: Pick<OrderRow, 'currency' | 'status' | 'totalMinor'>,
  orderBalance: number,
  lines: { id: string; costMinor: number; shipsLater?: boolean }[],
  pays: Pick<PaymentRow, 'kind' | 'amountMinor' | 'currency' | 'orderLineId'>[],
): Map<string, number> {
  if (orderBalance <= 0) return new Map(lines.map((l) => [l.id, 0]));
  const refunds = lineRefunds(order, lines, pays);
  const own = new Map(lines.map((l) => [l.id, l.costMinor - (refunds.get(l.id) ?? 0)]));
  let whole = 0;
  for (const p of pays) {
    if (p.currency !== order.currency || p.kind === 'refund') continue;
    const paid = p.amountMinor;
    const lineCost = p.orderLineId ? own.get(p.orderLineId) : undefined;
    if (p.orderLineId && lineCost !== undefined) own.set(p.orderLineId, lineCost - paid);
    else whole += paid;
  }
  const before = lines.map((l) => own.get(l.id) ?? 0);
  const owing = before.map((x) => Math.max(0, x));
  const later = lines.map((l) => l.shipsLater === true);
  let shares: number[];
  if (whole === 0) shares = before.map(() => 0);
  else if (later.every((x) => x) || later.every((x) => !x)) shares = splitByWeights(whole, owing);
  else {
    // Lines shipping now first, then what is left on the ones shipping later.
    const nowOwed = owing.map((x, i) => (later[i] ? 0 : x));
    const laterOwed = owing.map((x, i) => (later[i] ? x : 0));
    const first = Math.min(
      whole,
      nowOwed.reduce((a, b) => a + b, 0),
    );
    const rest = whole - first;
    const nowShares = first > 0 ? splitByWeights(first, nowOwed) : nowOwed.map(() => 0);
    const laterShares =
      rest > 0 && laterOwed.some((x) => x > 0) ? splitByWeights(rest, laterOwed) : laterOwed.map(() => 0);
    shares = nowShares.map((x, i) => x + (laterShares[i] ?? 0));
  }
  return new Map(lines.map((l, i) => [l.id, Math.max(0, (before[i] ?? 0) - (shares[i] ?? 0))]));
}

const lineCost = (l: OrderLineRow) =>
  l.lineTotalMinor + l.allocShippingMinor + l.allocTaxMinor + l.allocFeesMinor - l.allocDiscountMinor;

/**
 * Each item's remaining balance on its purchase order, for many orders at once (lists).
 * Keyed by item id.
 */
export function itemBalancesForOrders(db: Db, collectionId: string, orderIds: string[]): Map<string, number> {
  const out = new Map<string, number>();
  if (orderIds.length === 0) return out;
  const rows = db
    .select()
    .from(orders)
    .where(and(eq(orders.collectionId, collectionId), inArray(orders.id, orderIds)))
    .all();
  const allLines = db.select().from(orderLines).where(inArray(orderLines.orderId, orderIds)).all();
  const allPays = db.select().from(payments).where(inArray(payments.orderId, orderIds)).all();
  for (const order of rows) {
    const lines = allLines.filter((l) => l.orderId === order.id);
    const pays = allPays.filter((p) => p.orderId === order.id);
    const balance = checks(order, lines, pays).balanceDue;
    const byLine = lineBalances(
      order,
      balance,
      lines.map((l) => ({ id: l.id, costMinor: lineCost(l), shipsLater: l.shipsLater })),
      pays,
    );
    for (const l of lines) if (l.itemId) out.set(l.itemId, byLine.get(l.id) ?? 0);
  }
  return out;
}

/**
 * Each sale line's share of the cash in hand: what the line brought in (price − discount +
 * shipping charged − fees − postage, as allocated), scaled so the shares add up to `net`
 * exactly (net received may differ from the calculation).
 */
export function lineProceeds(
  lines: Pick<
    OrderLineRow,
    'lineTotalMinor' | 'allocDiscountMinor' | 'allocShippingMinor' | 'allocFeesMinor' | 'allocShippingCostMinor'
  >[],
  net: number,
): number[] {
  const own = lines.map(
    (l) => l.lineTotalMinor - l.allocDiscountMinor + l.allocShippingMinor - l.allocFeesMinor - l.allocShippingCostMinor,
  );
  const calculated = own.reduce((a, b) => a + b, 0);
  if (calculated === net) return own;
  const weights = own.some((x) => x > 0) ? own.map((x) => Math.max(0, x)) : lines.map(() => 1);
  return splitByWeights(net, weights);
}

function checks(order: OrderRow, lines: OrderLineRow[], pays: PaymentRow[]) {
  const linesTotal = lines.reduce((a, l) => a + l.lineTotalMinor, 0);
  const warnings: OrderWarning[] = [];
  if (order.subtotalMinor !== 0 && order.subtotalMinor !== linesTotal) {
    warnings.push({
      code: 'subtotal_mismatch',
      message: T('orders.warning.subtotal_mismatch'),
      expected: linesTotal,
      actual: order.subtotalMinor,
    });
  }
  const expectedTotal = expectedOrderTotal({
    linesTotalMinor: linesTotal,
    shippingMinor: order.shippingMinor,
    taxMinor: order.taxMinor,
    feesMinor: order.feesMinor,
    discountMinor: order.discountMinor,
    direction: order.direction,
  });
  if (lines.length > 0 && order.totalMinor !== expectedTotal) {
    warnings.push({
      code: 'total_mismatch',
      message: T('orders.warning.total_mismatch'),
      expected: expectedTotal,
      actual: order.totalMinor,
    });
  }
  const refunds = orderRefunds(order, pays);
  let netProceeds: number | null = null;
  if (order.direction === 'sale') {
    const calculated =
      linesTotal - order.discountMinor + order.shippingMinor - order.feesMinor - order.shippingCostMinor;
    // A refund to the buyer (part of the price given back) comes off the cash in hand.
    netProceeds = (order.netReceivedMinor ?? calculated) - refunds.costRefundMinor;
    if (order.netReceivedMinor !== null && order.netReceivedMinor !== calculated) {
      warnings.push({
        code: 'net_received_differs',
        message: T('orders.warning.net_received_differs'),
        expected: calculated,
        actual: order.netReceivedMinor,
      });
    }
  }
  if (pays.some((p) => p.currency !== order.currency)) {
    warnings.push({
      code: 'payment_other_currency',
      message: T('orders.warning.payment_other_currency'),
    });
  }
  return { linesTotal, balanceDue: refunds.balanceMinor, refunds, netProceeds, warnings };
}

// --- Reading ------------------------------------------------------------------------

function getOrderRow(db: Db, collectionId: string, orderId: string): OrderRow {
  const row = db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.collectionId, collectionId)))
    .get();
  if (!row) throw new CoreError('not_found', msg('orders.suchOrderCollection'), { orderId });
  return row;
}

export function getOrder(db: Db, collectionId: string, orderId: string): OrderView {
  const order = getOrderRow(db, collectionId, orderId);
  const lines = db
    .select()
    .from(orderLines)
    .where(eq(orderLines.orderId, orderId))
    .orderBy(asc(orderLines.lineNo))
    .all();
  const pays = db
    .select()
    .from(payments)
    .where(eq(payments.orderId, orderId))
    .orderBy(asc(payments.paidOn), asc(payments.id))
    .all();
  const c = checks(order, lines, pays);
  const base = baseCurrencyOf(db, collectionId);
  const toBase = (minor: number) =>
    order.currency === base
      ? minor
      : order.fxRateToBase === null
        ? null
        : convertMinor(minor, order.currency, base, order.fxRateToBase);
  return {
    ...order,
    baseCurrency: base,
    totalBaseMinor: toBase(order.totalMinor),
    lines: (() => {
      const costs = lines.map((l) => ({ id: l.id, costMinor: lineCost(l), shipsLater: l.shipsLater }));
      const refunds = lineRefunds(order, costs, pays);
      // Sales: each line's share of the cash before refunds, less the refunds that came off it.
      const proceeds =
        order.direction === 'sale' ? lineProceeds(lines, (c.netProceeds ?? 0) + c.refunds.costRefundMinor) : null;
      const owed = lineBalances(order, c.balanceDue, costs, pays);
      // A purchase in another currency with its own rate is converted once and shared over its
      // lines, as Spending and item costs do, so the page agrees with them to the cent.
      const netCosts = lines.map((l, i) => (costs[i]?.costMinor ?? 0) - (refunds.get(l.id) ?? 0));
      const baseCosts =
        order.direction === 'purchase' && order.currency !== base && order.fxRateToBase !== null
          ? convertOrderParts(db, base, order, netCosts)
          : null;
      const itemIds = lines.map((l) => l.itemId).filter((x): x is string => !!x);
      const itemOf = new Map(
        itemIds.length === 0
          ? []
          : db
              .select({
                id: items.id,
                status: items.status,
                name: items.name,
                productName: products.name,
                deletedAt: items.deletedAt,
              })
              .from(items)
              .leftJoin(products, eq(products.id, items.productId))
              .where(inArray(items.id, itemIds))
              .all()
              .map((r) => [r.id, r]),
      );
      const fromIds = [...new Set(lines.map((l) => l.fromOrderId).filter((x): x is string => !!x))];
      const fromOrders = new Map(
        fromIds.length === 0
          ? []
          : db
              .select({ id: orders.id, orderNumber: orders.orderNumber })
              .from(orders)
              .where(inArray(orders.id, fromIds))
              .all()
              .map((r) => [r.id, r]),
      );
      return lines.map((l, i) => {
        const cost = lineCost(l);
        const share = proceeds ? (proceeds[i] ?? 0) - (refunds.get(l.id) ?? 0) : null;
        let gain: number | null = null;
        if (share !== null && l.kind === 'item' && l.itemId) {
          const shareBase = toBase(share);
          const kind = db
            .select({ role: items.role, trackingMode: items.trackingMode })
            .from(items)
            .where(eq(items.id, l.itemId))
            .get();
          // A pack counts only what is still in it when sold (items sold on their own left
          // earlier); part of a track lot counts its pieces at the lot's average cost.
          const itemCostBase =
            kind?.trackingMode === 'lot' && order.direction === 'sale'
              ? lotCostOfPieces(db, collectionId, l.itemId, l.quantity, l.id)
              : kind?.role === 'pack' && order.direction === 'sale'
                ? packCostAtSale(db, collectionId, l.itemId, order.id)
                : itemCost(db, collectionId, l.itemId).totalMinor;
          gain = shareBase === null || itemCostBase === null ? null : shareBase - itemCostBase;
        }
        return {
          ...l,
          costMinor: cost,
          costBaseMinor: baseCosts ? (baseCosts[i] ?? null) : toBase(cost - (refunds.get(l.id) ?? 0)),
          proceedsMinor: share,
          gainMinor: gain,
          balanceDueMinor: owed.get(l.id) ?? 0,
          refundMinor: refunds.get(l.id) ?? 0,
          paidMinor: Math.max(0, cost - (refunds.get(l.id) ?? 0) - (owed.get(l.id) ?? 0)),
          itemStatus: l.itemId ? (itemOf.get(l.itemId)?.status ?? null) : null,
          itemName: l.itemId ? (itemOf.get(l.itemId)?.name ?? itemOf.get(l.itemId)?.productName ?? null) : null,
          itemInTrash: l.itemId ? itemOf.get(l.itemId)?.deletedAt != null : false,
          fromOrder: l.fromOrderId ? (fromOrders.get(l.fromOrderId) ?? null) : null,
        };
      });
    })(),
    payments: pays,
    linesTotalMinor: c.linesTotal,
    balanceDueMinor: c.balanceDue,
    costRefundMinor: c.refunds.costRefundMinor,
    netTotalMinor: c.refunds.netTotalMinor,
    netProceedsMinor: c.netProceeds,
    warnings: c.warnings,
    billedElsewhere: db
      .select({
        lineId: orderLines.id,
        itemId: orderLines.itemId,
        orderId: orders.id,
        orderNumber: orders.orderNumber,
        lineTotalMinor: orderLines.lineTotalMinor,
      })
      .from(orderLines)
      .innerJoin(orders, eq(orders.id, orderLines.orderId))
      .where(and(eq(orderLines.fromOrderId, orderId), isNull(orders.deletedAt)))
      .all(),
  };
}

export interface OrderListOptions {
  direction?: (typeof ORDER_DIRECTIONS)[number];
  status?: (typeof ORDER_STATUSES)[number];
  retailerId?: string;
  /** Just these orders, all of them (no page limit). */
  ids?: string[];
  limit?: number;
  offset?: number;
}

export function listOrders(db: Db, collectionId: string, opts: OrderListOptions = {}): OrderRow[] {
  const where: SQL[] = [eq(orders.collectionId, collectionId), isNull(orders.deletedAt)];
  if (opts.direction) where.push(eq(orders.direction, opts.direction));
  if (opts.status) where.push(eq(orders.status, opts.status));
  if (opts.retailerId) where.push(eq(orders.retailerId, opts.retailerId));
  if (opts.ids) {
    if (opts.ids.length === 0) return [];
    where.push(inArray(orders.id, opts.ids));
  }
  return db
    .select()
    .from(orders)
    .where(and(...where))
    .orderBy(desc(orders.orderedOn), desc(orders.id))
    .limit(opts.ids ? opts.ids.length : Math.min(opts.limit ?? 200, 1000))
    .offset(opts.ids ? 0 : (opts.offset ?? 0))
    .all();
}

export interface OrderSummary extends OrderRow {
  retailerName: string | null;
  /** Item lines on the order. */
  itemCount: number;
  /** Lines that are not items (parts, expenses). */
  otherLineCount: number;
  balanceDueMinor: number;
  /** Refunds that lowered what the order cost (see refunds.ts). */
  costRefundMinor: number;
  totalBaseMinor: number | null;
  /** Sales: cash in hand (net received if known, else calculated), less refunds to the buyer. */
  netProceedsMinor: number | null;
}

/** listOrders plus what a list screen shows: retailer name, line counts, balance due. */
export function listOrderSummaries(db: Db, collectionId: string, opts: OrderListOptions = {}): OrderSummary[] {
  const rows = listOrders(db, collectionId, opts);
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const base = baseCurrencyOf(db, collectionId);
  const retailerNames = new Map(
    db
      .select({ id: retailers.id, name: retailers.name })
      .from(retailers)
      .where(eq(retailers.collectionId, collectionId))
      .all()
      .map((r) => [r.id, r.name]),
  );
  const lineCounts = new Map<string, { items: number; other: number; total: number }>();
  for (const l of db
    .select({ orderId: orderLines.orderId, kind: orderLines.kind, lineTotalMinor: orderLines.lineTotalMinor })
    .from(orderLines)
    .where(inArray(orderLines.orderId, ids))
    .all()) {
    const c = lineCounts.get(l.orderId) ?? { items: 0, other: 0, total: 0 };
    if (l.kind === 'item') c.items++;
    else c.other++;
    c.total += l.lineTotalMinor;
    lineCounts.set(l.orderId, c);
  }
  const paysByOrder = new Map<string, PaymentRow[]>();
  for (const p of db.select().from(payments).where(inArray(payments.orderId, ids)).all()) {
    const list = paysByOrder.get(p.orderId) ?? [];
    list.push(p);
    paysByOrder.set(p.orderId, list);
  }
  return rows.map((r) => {
    const refunds = orderRefunds(r, paysByOrder.get(r.id) ?? []);
    return {
      ...r,
      retailerName: r.retailerId ? (retailerNames.get(r.retailerId) ?? null) : null,
      itemCount: lineCounts.get(r.id)?.items ?? 0,
      otherLineCount: lineCounts.get(r.id)?.other ?? 0,
      balanceDueMinor: refunds.balanceMinor,
      costRefundMinor: refunds.costRefundMinor,
      totalBaseMinor:
        r.currency === base
          ? r.totalMinor
          : r.fxRateToBase === null
            ? null
            : convertMinor(r.totalMinor, r.currency, base, r.fxRateToBase),
      netProceedsMinor:
        r.direction === 'sale'
          ? (r.netReceivedMinor ??
              (lineCounts.get(r.id)?.total ?? 0) -
                r.discountMinor +
                r.shippingMinor -
                r.feesMinor -
                r.shippingCostMinor) - refunds.costRefundMinor
          : null,
    };
  });
}

/** Live order lines (purchase or sale) that point at this item. */
export function orderLinesForItem(db: Db, collectionId: string, itemId: string) {
  return db
    .select({
      line: orderLines,
      direction: orders.direction,
      currency: orders.currency,
      orderId: orders.id,
      status: orders.status,
    })
    .from(orderLines)
    .innerJoin(orders, eq(orders.id, orderLines.orderId))
    .where(and(eq(orderLines.collectionId, collectionId), eq(orderLines.itemId, itemId), isNull(orders.deletedAt)))
    .all();
}

// --- Writing ------------------------------------------------------------------------

function invalid(field: string, message: Message): CoreError {
  return new CoreError('validation_failed', message, { fields: { [field]: [message.text] } });
}

export function baseCurrencyOf(db: Db, collectionId: string): string {
  const base = db
    .select({ base: collections.baseCurrency })
    .from(collections)
    .where(eq(collections.id, collectionId))
    .get()?.base;
  if (!base) throw new CoreError('not_found', msg('orders.suchCollection'));
  return base;
}

/**
 * The rate (base units per one unit of `currency`, major units) that makes `totalMinor`
 * come to `totalBaseMinor`. Null clears it; same currency needs none.
 */
export function rateFromBaseTotal(
  totalMinor: number,
  currency: string,
  totalBaseMinor: number | null,
  base: string,
): number | null {
  if (totalBaseMinor === null || currency === base) return null;
  if (totalMinor === 0) {
    if (totalBaseMinor === 0) return null;
    throw invalid('totalBaseMinor', msg('orders.enterOrderTotalFirst'));
  }
  if (totalBaseMinor === 0) throw invalid('totalBaseMinor', msg('orders.whatCostYouMust'));
  return totalBaseMinor / 10 ** minorDigits(base) / (totalMinor / 10 ** minorDigits(currency));
}

/** Turns `totalBaseMinor` (if sent) into fxRateToBase on the header. */
function withBaseTotal<T extends { totalBaseMinor?: number | null; fxRateToBase?: number | null }>(
  db: Db,
  ctx: Context,
  header: T,
  totalMinor: number,
  currency: string,
): Omit<T, 'totalBaseMinor'> {
  const { totalBaseMinor, ...rest } = header;
  if (totalBaseMinor === undefined) return rest;
  const base = baseCurrencyOf(db, ctx.collectionId);
  return { ...rest, fxRateToBase: rateFromBaseTotal(totalMinor, currency, totalBaseMinor, base) };
}

function checkHeader(db: Db, ctx: Context, o: Partial<OrderRow>): void {
  checkReferenceLinks(db, ctx.collectionId, { retailerId: 'retailer' }, o);
  const base = baseCurrencyOf(db, ctx.collectionId);
  if (o.currency === base && o.fxRateToBase != null) {
    throw invalid('fxRateToBase', msg('orders.exchangeRateNeededWhen'));
  }
  if (o.direction !== 'sale' && ((o.shippingCostMinor ?? 0) !== 0 || o.netReceivedMinor != null)) {
    throw invalid('shippingCostMinor', msg('orders.shippingCostNetReceived'));
  }
}

/**
 * Checks an order's lines. Returns the new item lines that bill a preorder: the item is
 * preordered on another open or partly received purchase order. Saving moves its line
 * here with its deposit, as Mark arrived → on a new order does (billing.ts, 2026-12-04).
 */
function checkLines(db: Db, ctx: Context, orderId: string | null, direction: string, lines: LineIn[]): LineIn[] {
  const seen = new Set<string>();
  const billing: LineIn[] = [];
  lines.forEach((line, i) => {
    const at = (f: string) => `lines.${i}.${f}`;
    if (line.kind === 'item' && !line.itemId) throw invalid(at('itemId'), msg('orders.itemLineNeedsItem'));
    if (line.kind !== 'item' && line.itemId) throw invalid(at('itemId'), msg('orders.itemLinesPointItem'));
    if (line.expenseCategoryId)
      checkReferenceLinks(
        db,
        ctx.collectionId,
        { [at('expenseCategoryId')]: 'expense_category' },
        { [at('expenseCategoryId')]: line.expenseCategoryId },
      );
    // Only a lot line of a purchase arrives loose; expense and parts lines never do (review C7).
    if (line.arrivesLoose && !line.itemId) throw invalid(at('arrivesLoose'), msg('orders.looseOnlyTrackBought'));
    if (line.itemId) {
      if (seen.has(line.itemId)) throw invalid(at('itemId'), msg('orders.itemOrderTwice'));
      seen.add(line.itemId);
      const item = db
        .select({
          id: items.id,
          deletedAt: items.deletedAt,
          partOfItemId: items.partOfItemId,
          trackingMode: items.trackingMode,
          status: items.status,
        })
        .from(items)
        .where(and(eq(items.id, line.itemId), eq(items.collectionId, ctx.collectionId)))
        .get();
      // An item in the trash may stay on an order that already lists it (editing the order's
      // other fields must not fail; 2026-12-05), but can't be added to one.
      const keptFromTrash =
        item?.deletedAt != null &&
        orderId !== null &&
        db
          .select({ id: orderLines.id })
          .from(orderLines)
          .where(and(eq(orderLines.orderId, orderId), eq(orderLines.itemId, line.itemId)))
          .get() !== undefined;
      if (!item || (item.deletedAt !== null && !keptFromTrash)) {
        throw invalid(at('itemId'), msg('orders.suchItemCollection'));
      }
      if (item.partOfItemId && direction === 'purchase') {
        throw invalid(at('itemId'), msg('orders.itemCamePackPut'));
      }
      if (line.arrivesLoose && (direction !== 'purchase' || item.trackingMode !== 'lot')) {
        throw invalid(at('arrivesLoose'), msg('orders.looseOnlyTrackBought'));
      }
      // A track lot can be sold a few pieces at a time, so it may be on several sales, and
      // bought again and again, so on several purchases too (§13 2026-12-11, T3).
      const elsewhere =
        item.trackingMode === 'lot'
          ? []
          : orderLinesForItem(db, ctx.collectionId, line.itemId).filter(
              // A cancelled order gave its items back, so they can go on another one: a sale's
              // to the collection, a purchase's (a preorder cancelled at one shop, ordered at
              // another) to be bought again (pre-beta review 7a).
              (o) => o.direction === direction && o.orderId !== orderId && o.status !== 'cancelled',
            );
      const preorder = elsewhere[0];
      if (
        direction === 'purchase' &&
        !line.id &&
        elsewhere.length === 1 &&
        preorder &&
        (preorder.status === 'open' || preorder.status === 'partially_received') &&
        // Only preorders: an owned item picked by mistake must not leave its order quietly
        // (owned items that still owe go through "Add preordered items" on purpose).
        item.status === 'preordered'
      ) {
        billing.push(line);
      } else if (elsewhere.length > 0) {
        throw new CoreError('validation_failed', msg('orders.itemOnAnother', { direction }), {
          fields: { [at('itemId')]: ['already on another order'] },
          orderId: elsewhere[0]?.orderId,
        });
      }
    }
    if (line.productId) {
      const p = getProduct(db, ctx.collectionId, line.productId);
      if (p.deletedAt !== null) throw invalid(at('productId'), msg('orders.productTrash'));
    }
  });
  return billing;
}

/** Moves the preorder lines `checkLines` found onto this order, at the prices given here. */
function billPreorderLines(t: Db, ctx: Context, orderId: string, billing: LineIn[]): void {
  if (billing.length === 0) return;
  billItems(t, ctx, {
    items: billing.map((l) => ({
      itemId: l.itemId as string,
      priceMinor: l.lineTotalMinor ?? l.unitPriceMinor * l.quantity,
    })),
    // The totals typed on the order already count these items.
    target: { kind: 'existing', orderId, keepTotals: true },
  });
}

/**
 * Writes lines (keeping ids of lines sent with `id`) and recomputes allocations. `sent` is every
 * line the caller sent, including preorder lines being billed here, which `input` leaves out:
 * error positions and the "adds a line" check refer to it.
 */
function writeLines(
  tx: Db,
  ctx: Context,
  order: OrderRow,
  input: LineIn[] | undefined,
  sent: LineIn[] = input ?? [],
): string[] {
  let droppedLots: string[] = [];
  const existing = tx.select().from(orderLines).where(eq(orderLines.orderId, order.id)).all();
  if (input !== undefined) {
    const keep = new Set(input.map((l) => l.id).filter((x): x is string => !!x));
    for (const lineId of keep) {
      if (!existing.some((e) => e.id === lineId)) throw invalid('lines', msg('orders.lineIdDoesBelong'));
    }
    // A line sent back with a different item (or kind) is a new line, not the old one edited:
    // its track movements and modifications belong to the old item (Codex review #7).
    const replaced = new Set(
      input
        .filter((l) => {
          const e = l.id ? existing.find((x) => x.id === l.id) : undefined;
          return e !== undefined && (e.kind !== l.kind || (e.itemId ?? null) !== (l.itemId ?? null));
        })
        .map((l) => l.id as string),
    );
    if (replaced.size > 0) {
      // A deposit tied to a line belongs to that item: changing the line's item is refused until
      // the payment is moved (to another line or the whole order) or deleted, rather than quietly
      // turning it into a whole-order payment spread over other items (the maintainer, 2026-12-08).
      const paid = tx
        .select({ lineId: payments.orderLineId })
        .from(payments)
        .where(inArray(payments.orderLineId, [...replaced]))
        .get();
      if (paid) {
        const i = sent.findIndex((l) => l.id === paid.lineId);
        throw invalid(`lines.${i}.itemId`, msg('orders.changedLineHasPayment'));
      }
      input = input.map((l) => (l.id && replaced.has(l.id) ? { ...l, id: undefined } : l));
      for (const lineId of replaced) keep.delete(lineId);
    }
    const dropped = existing.filter((e) => !keep.has(e.id)).map((e) => e.id);
    if (dropped.length > 0) {
      // Counted track a removed purchase line brought goes with it (checked by syncOrderTrack).
      if (order.direction === 'purchase') droppedLots = dropOrderLineTrack(tx, ctx, dropped);
      const usedByTrack = tx
        .select({ id: trackMovements.id })
        .from(trackMovements)
        .where(inArray(trackMovements.orderLineId, dropped))
        .get();
      // Trashed modifications count too: they keep their link, so deleting the line would
      // fail at the foreign key (Codex review of 9b07a6c).
      const usedByMod = tx
        .select({ id: modifications.id })
        .from(modifications)
        .where(inArray(modifications.sourceOrderLineId, dropped))
        .get();
      if (usedByTrack || usedByMod) {
        throw invalid('lines', msg('orders.removedLineUsedTrack'));
      }
      // Removing a paid line and adding another in the same save is the same change by another
      // route (Codex review of 88b3a7b): refused too. Removing it on its own is fine.
      const adds = replaced.size > 0 || sent.some((l) => !l.id);
      const paidDropped = adds
        ? tx.select({ id: payments.id }).from(payments).where(inArray(payments.orderLineId, dropped)).get()
        : undefined;
      if (paidDropped) throw invalid('lines', msg('orders.removedLineHasPayment'));
      // A payment for a removed line stays on the order, for the whole order.
      tx.update(payments).set({ orderLineId: null }).where(inArray(payments.orderLineId, dropped)).run();
      tx.delete(orderLines).where(inArray(orderLines.id, dropped)).run();
    }
    // Park kept lines on unique negative numbers first, so renumbering never collides
    // with the (order, line_no) unique index.
    tx.select({ id: orderLines.id })
      .from(orderLines)
      .where(eq(orderLines.orderId, order.id))
      .all()
      .forEach((r, i) => {
        tx.update(orderLines)
          .set({ lineNo: -1 - i })
          .where(eq(orderLines.id, r.id))
          .run();
      });
    // A new purchase line for an item that is still preordered ships later by default (§13
    // 2026-12-18). A preorder billed here from another order isn't in `input` (billing.ts).
    const newItemIds = input
      .filter((l) => !l.id && l.itemId && l.shipsLater === undefined)
      .map((l) => l.itemId as string);
    const preordered = new Set(
      order.direction === 'purchase' && newItemIds.length > 0
        ? tx
            .select({ id: items.id })
            .from(items)
            .where(and(inArray(items.id, newItemIds), eq(items.status, 'preordered')))
            .all()
            .map((r) => r.id)
        : [],
    );
    input.forEach((l, i) => {
      const values = {
        kind: l.kind,
        itemId: l.itemId ?? null,
        productId: l.productId ?? null,
        expenseCategoryId: l.expenseCategoryId ?? null,
        description: l.description ?? null,
        quantity: l.quantity,
        unitPriceMinor: l.unitPriceMinor,
        lineTotalMinor: l.lineTotalMinor ?? l.quantity * l.unitPriceMinor,
        lineNo: i + 1,
        ...(l.arrivesLoose !== undefined ? { arrivesLoose: l.arrivesLoose } : {}),
        ...(l.shipsLater !== undefined
          ? { shipsLater: l.shipsLater }
          : !l.id && preordered.has(l.itemId ?? '')
            ? { shipsLater: true }
            : {}),
      };
      if (l.id) tx.update(orderLines).set(values).where(eq(orderLines.id, l.id)).run();
      else
        tx.insert(orderLines)
          .values({ ...values, collectionId: ctx.collectionId, orderId: order.id })
          .run();
    });
  }
  const lines = tx
    .select()
    .from(orderLines)
    .where(eq(orderLines.orderId, order.id))
    .orderBy(asc(orderLines.lineNo))
    .all();
  allocateExtras(order, lines).forEach((alloc, i) => {
    tx.update(orderLines)
      .set(alloc)
      .where(eq(orderLines.id, (lines[i] as OrderLineRow).id))
      .run();
  });
  return droppedLots;
}

/**
 * Creates an order. A sale of items is made by recordSale or sellTrackPieces, which also mark the
 * items sold and move track pieces out (`opts.saleService`); here it's refused (Codex review #9).
 */
export function createOrder(db: Db, ctx: Context, input: unknown, opts: { saleService?: boolean } = {}): OrderView {
  const { lines, ...raw } = parseInput(CreateOrder, input);
  const header = withBaseTotal(db, ctx, raw, raw.totalMinor ?? 0, raw.currency);
  const direction = header.direction ?? 'purchase';
  if (direction === 'sale' && !opts.saleService && (lines ?? []).some((l) => l.itemId)) {
    throw invalid('lines', msg('orders.saleUseSaleFlow'));
  }
  checkHeader(db, ctx, { ...header, direction });
  const billing = checkLines(db, ctx, null, direction, lines ?? []);
  const own = (lines ?? []).filter((l) => !billing.includes(l));
  const orderId = db.transaction((tx) => {
    const t = tx as unknown as Db;
    const order = t
      .insert(orders)
      .values({ ...header, direction, collectionId: ctx.collectionId, createdBy: ctx.actor.userId ?? null })
      .returning()
      .get();
    writeLines(t, ctx, order, own, lines ?? []);
    billPreorderLines(t, ctx, order.id, billing);
    syncOrderTrack(t, ctx, order.id);
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'create',
      targetType: 'orders',
      targetId: order.id,
      changes: { totalMinor: [null, order.totalMinor], lines: [null, (lines ?? []).length] },
    });
    return order.id;
  });
  reindexOrderItems(db, orderId);
  return getOrder(db, ctx.collectionId, orderId);
}

/**
 * `approving` is for approveDraftOrder only: it is the one way an order leaves draft, since
 * it also moves the draft items (adversarial review 2026-12-09 #4).
 */
export function updateOrder(
  db: Db,
  ctx: Context,
  orderId: string,
  input: unknown,
  opts: { approving?: boolean } = {},
): OrderView {
  const { version, lines, ...raw } = parseInput(UpdateOrder, input);
  const before = getOrderRow(db, ctx.collectionId, orderId);
  // Items on the order before the edit: one taken off must lose its order number in search.
  const itemsBefore = orderItemIds(db, orderId);
  const patch = withBaseTotal(db, ctx, raw, raw.totalMinor ?? before.totalMinor, raw.currency ?? before.currency);
  // Switching an order to the base currency drops its rate.
  if (raw.currency !== undefined && raw.currency === baseCurrencyOf(db, ctx.collectionId)) patch.fxRateToBase = null;
  if (before.deletedAt !== null) throw new CoreError('not_found', msg('orders.orderTrash'), { orderId });
  checkVersion(before.version, version);
  const merged = { ...before, ...patch };
  if ((before.status === 'draft') !== (merged.status === 'draft') && !opts.approving) {
    throw new CoreError('validation_failed', msg('orders.draftStatusOnlyByApproving'), {
      fields: { status: ['draft'] },
    });
  }
  checkHeader(db, ctx, merged);
  const billing = lines ? checkLines(db, ctx, orderId, before.direction, lines) : [];
  const own = lines?.filter((l) => !billing.includes(l));
  // A sale's items change status with it, so they're fixed once it's recorded: changing them
  // here would leave items sold that aren't on it, or on it but still owned (L2 review B3).
  const isSale = before.direction === 'sale';
  if (isSale && lines) checkSaleLinesKept(db, orderId, lines);
  const cancelling = isSale && before.status !== 'cancelled' && merged.status === 'cancelled';
  const reopening = isSale && before.status === 'cancelled' && merged.status !== 'cancelled';
  if (reopening && !lines) checkLines(db, ctx, orderId, 'sale', liveLinesOf(db, orderId));
  // A purchase reopened after its items went on another purchase would list them twice.
  const reopeningPurchase = !isSale && before.status === 'cancelled' && merged.status !== 'cancelled';
  if (reopeningPurchase && !lines) checkLines(db, ctx, orderId, 'purchase', liveLinesOf(db, orderId));
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    const after = t
      .update(orders)
      .set({ ...patch, version: before.version + 1, updatedAt: Date.now() })
      .where(eq(orders.id, orderId))
      .returning()
      .get();
    const droppedLots = writeLines(t, ctx, after, own, lines);
    billPreorderLines(t, ctx, orderId, billing);
    syncOrderTrack(t, ctx, orderId, droppedLots);
    // Cancelling a sale gives its items back; reopening it sells them again.
    if (cancelling) {
      const today = new Date().toISOString().slice(0, 10);
      moveSaleItems(t, ctx, orderId, 'sold', 'owned', today);
      moveSoldPieces(t, ctx, orderId, 'back', today);
    } else if (reopening) {
      moveSaleItems(t, ctx, orderId, 'owned', 'sold', after.orderedOn);
      moveSoldPieces(t, ctx, orderId, 'out', after.orderedOn);
    }
    const changes: Record<string, [unknown, unknown]> = {};
    for (const key of Object.keys(patch)) {
      const k = key as keyof OrderRow;
      if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) changes[key] = [before[k], after[k]];
    }
    if (lines) changes.lines = [null, lines.length];
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'orders',
      targetId: orderId,
      changes,
    });
  });
  reindexOrderItems(db, orderId, itemsBefore);
  return getOrder(db, ctx.collectionId, orderId);
}

/** A sale's item lines as checkLines takes them. */
function liveLinesOf(db: Db, orderId: string): LineIn[] {
  return db
    .select()
    .from(orderLines)
    .where(eq(orderLines.orderId, orderId))
    .all()
    .filter((l) => l.itemId)
    .map((l) => ({ id: l.id, kind: 'item' as const, itemId: l.itemId, quantity: l.quantity, unitPriceMinor: 0 }));
}

/** Refuses an edit that adds or removes a sale's items, or changes how many track pieces it sold. */
function checkSaleLinesKept(db: Db, orderId: string, lines: LineIn[]): void {
  const before = db
    .select({ itemId: orderLines.itemId, quantity: orderLines.quantity, trackingMode: items.trackingMode })
    .from(orderLines)
    .innerJoin(items, eq(items.id, orderLines.itemId))
    .where(eq(orderLines.orderId, orderId))
    .all();
  const after = new Map(lines.filter((l) => l.itemId).map((l) => [l.itemId as string, l.quantity ?? 1]));
  const same =
    before.length === after.size &&
    before.every(
      (b) =>
        after.has(b.itemId as string) && (b.trackingMode !== 'lot' || after.get(b.itemId as string) === b.quantity),
    );
  if (!same) throw invalid('lines', msg('orders.saleItemsFixed'));
}

/**
 * Track pieces on a sale: deleting the sale puts them back loose; restoring it takes them
 * out again (refused, like any movement, if they are no longer there).
 */
function moveSoldPieces(tx: Db, ctx: Context, orderId: string, way: 'back' | 'out', on: string) {
  const lines = tx
    .select({ id: orderLines.id, itemId: orderLines.itemId, quantity: orderLines.quantity })
    .from(orderLines)
    .innerJoin(items, eq(items.id, orderLines.itemId))
    .where(and(eq(orderLines.orderId, orderId), eq(items.trackingMode, 'lot')))
    .all();
  for (const l of lines) {
    // What this line's own movements took out so far (out minus back). A line from before
    // 2026-12-09 that sold a lot whole has none: it took nothing out, so nothing goes back
    // and nothing is taken out again (adversarial review 2026-12-09, follow-up to #6).
    const linked = tx
      .select({
        from: trackMovements.fromBucket,
        to: trackMovements.toBucket,
        fromFlag: trackMovements.fromFlag,
        toFlag: trackMovements.toFlag,
        pieces: trackMovements.pieces,
        reason: trackMovements.reason,
      })
      .from(trackMovements)
      // Only this lot's sale and put-back movements: a movement on another lot (or any other
      // kind) linked to the same line isn't part of this sale (Codex review of 62bc27c).
      .where(
        and(
          eq(trackMovements.orderLineId, l.id),
          eq(trackMovements.itemId, l.itemId as string),
          inArray(trackMovements.reason, ['sell', 'count_correction']),
        ),
      )
      .orderBy(asc(trackMovements.createdAt), asc(trackMovements.id))
      .all();
    if (linked.length === 0) continue;
    // Back to where the sale took them from (a sale from the pieces flagged for sale keeps that
    // flag), and out again from where the last put-back left them: a sale cancelled before this
    // rule put them back unflagged (Codex adversarial reviews 2026-12-09, batch 6).
    const sold = linked.find((m) => m.reason === 'sell' && m.from && !m.to);
    const putBack = linked.filter((m) => m.reason === 'count_correction' && !m.from && m.to).at(-1);
    const place =
      way === 'back'
        ? { bucket: sold?.from ?? 'loose', flag: sold?.fromFlag ?? 'none' }
        : { bucket: putBack?.to ?? sold?.from ?? 'loose', flag: putBack?.toFlag ?? sold?.fromFlag ?? 'none' };
    const takenOut = linked.reduce((n, m) => n + (m.from && !m.to ? m.pieces : !m.from && m.to ? -m.pieces : 0), 0);
    const pieces = way === 'back' ? takenOut : l.quantity;
    if (pieces <= 0 || (way === 'out' && takenOut > 0)) continue;
    recordTrackMovement(
      tx,
      ctx,
      l.itemId as string,
      {
        occurredOn: on,
        ...(way === 'back' ? { to: place } : { from: place }),
        pieces,
        reason: way === 'back' ? 'count_correction' : 'sell',
        orderLineId: l.id,
        note: T(way === 'back' ? 'orders.saleDeleted' : 'orders.saleRestored'),
      },
      { fromSale: true },
    );
  }
}

function moveSaleItems(
  tx: Db,
  ctx: Context,
  orderId: string,
  from: 'sold' | 'owned',
  to: 'sold' | 'owned',
  on: string,
) {
  const itemIds = tx
    .select({ itemId: orderLines.itemId })
    .from(orderLines)
    .where(eq(orderLines.orderId, orderId))
    .all()
    .map((r) => r.itemId)
    .filter((x): x is string => !!x);
  if (itemIds.length === 0) return;
  for (const row of tx
    .select({ id: items.id, version: items.version })
    .from(items)
    // Track lots stay owned: a lot sale sells pieces, not the lot (see sellTrackPieces).
    .where(
      and(inArray(items.id, itemIds), eq(items.status, from), isNull(items.deletedAt), eq(items.trackingMode, 'unit')),
    )
    .all()) {
    // Read again: a load on the same sale may have moved already with its car (§13 2026-12-11).
    const fresh = tx
      .select({ status: items.status, version: items.version })
      .from(items)
      .where(eq(items.id, row.id))
      .get();
    if (!fresh || fresh.status !== from) continue;
    changeItemStatus(tx, ctx, row.id, {
      to,
      version: fresh.version,
      effectiveOn: on,
      reason: T(to === 'owned' ? 'orders.saleDeleted' : 'orders.saleRestored'),
      cascade: true,
    });
  }
}

export function deleteOrder(db: Db, ctx: Context, orderId: string): void {
  const before = getOrderRow(db, ctx.collectionId, orderId);
  if (before.deletedAt !== null) return;
  db.transaction((tx) => {
    tx.update(orders)
      .set({ deletedAt: Date.now(), version: before.version + 1 })
      .where(eq(orders.id, orderId))
      .run();
    syncOrderTrack(tx as unknown as Db, ctx, orderId);
    // A cancelled sale already gave its items back.
    if (before.direction === 'sale' && before.status !== 'cancelled') {
      const today = new Date().toISOString().slice(0, 10);
      moveSaleItems(tx as unknown as Db, ctx, orderId, 'sold', 'owned', today);
      moveSoldPieces(tx as unknown as Db, ctx, orderId, 'back', today);
    }
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'delete',
      targetType: 'orders',
      targetId: orderId,
    });
  });
  reindexOrderItems(db, orderId);
}

export function restoreOrder(db: Db, ctx: Context, orderId: string): OrderView {
  const row = getOrderRow(db, ctx.collectionId, orderId);
  if (row.deletedAt === null) return getOrder(db, ctx.collectionId, orderId);
  const lines = db.select().from(orderLines).where(eq(orderLines.orderId, orderId)).all();
  // Restoring must not put an item on two live orders of the same direction.
  checkLines(
    db,
    ctx,
    orderId,
    row.direction,
    lines
      .filter((l) => l.itemId)
      .map((l) => ({ id: l.id, kind: 'item' as const, itemId: l.itemId, quantity: l.quantity, unitPriceMinor: 0 })),
  );
  db.transaction((tx) => {
    tx.update(orders)
      .set({ deletedAt: null, version: row.version + 1 })
      .where(eq(orders.id, orderId))
      .run();
    syncOrderTrack(tx as unknown as Db, ctx, orderId);
    if (row.direction === 'sale' && row.status !== 'cancelled') {
      moveSaleItems(tx as unknown as Db, ctx, orderId, 'owned', 'sold', row.orderedOn);
      moveSoldPieces(tx as unknown as Db, ctx, orderId, 'out', row.orderedOn);
    }
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'restore',
      targetType: 'orders',
      targetId: orderId,
    });
  });
  reindexOrderItems(db, orderId);
  return getOrder(db, ctx.collectionId, orderId);
}

// --- Payments -----------------------------------------------------------------------

export function addPayment(db: Db, ctx: Context, orderId: string, input: unknown): OrderView {
  const data = parseInput(PaymentInput, input);
  const order = getOrderRow(db, ctx.collectionId, orderId);
  if (order.deletedAt !== null) throw new CoreError('not_found', msg('orders.orderTrash'), { orderId });
  // Sent again (its reply was lost): already recorded, so the order is answered as it is. Looked
  // up first, in the whole collection: billing may have moved the payment and its line to another
  // order since, and the repeat must not fail on that line (Codex reviews of cb05a98).
  // What this request asks for, as sent: compared on a repeat, so the same id for another order
  // or line is refused (Codex adversarial review 2026-12-09, batch 6).
  const requestKey = data.requestId
    ? JSON.stringify([
        orderId,
        data.orderLineId ?? null,
        data.kind,
        data.paidOn,
        data.amountMinor,
        data.currency ?? null,
        // Only when set, so keys saved before this existed still match a repeat.
        ...(data.leftOutOfSpending ? ['leftOut'] : []),
      ])
    : null;
  if (data.requestId) {
    const recorded = db
      .select()
      .from(payments)
      .where(and(eq(payments.collectionId, ctx.collectionId), eq(payments.requestId, data.requestId)))
      .get();
    if (recorded) {
      // The same id for another payment is a mistake, never a quiet "saved". Payments recorded
      // before request keys were kept are compared on what never changes: kind, date, amount.
      // A legacy one whose date or amount was edited later keeps what it had (updatePayment).
      const legacy: [string, string, string, number, string] | null =
        recorded.requestKey?.startsWith('["legacy",') === true
          ? (JSON.parse(recorded.requestKey) as [string, string, string, number, string])
          : recorded.requestKey === null
            ? ['legacy', recorded.kind, recorded.paidOn, recorded.amountMinor, recorded.currency]
            : null;
      const same = legacy
        ? legacy[1] === data.kind &&
          legacy[2] === data.paidOn &&
          legacy[3] === data.amountMinor &&
          (data.currency === undefined || legacy[4] === data.currency) &&
          !data.leftOutOfSpending // the tick didn't exist when those were recorded
        : recorded.requestKey === requestKey;
      if (!same) throw new CoreError('validation_failed', msg('orders.paymentRequestReused'));
      return getOrder(db, ctx.collectionId, orderId);
    }
  }
  checkReceiptLink(db, orderId, data.receiptLinkId);
  checkPaymentLine(db, orderId, data.orderLineId);
  if (data.leftOutOfSpending && data.kind === 'refund') throw invalid('leftOutOfSpending', msg('orders.refundLeftOut'));
  db.transaction((tx) => {
    const row = tx
      .insert(payments)
      .values({
        ...data,
        currency: data.currency ?? order.currency,
        requestKey,
        collectionId: ctx.collectionId,
        orderId,
        createdBy: ctx.actor.userId ?? null,
      })
      .returning()
      .get();
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'orders',
      targetId: orderId,
      changes: { [`payment.${row.kind}`]: [null, row.amountMinor] },
    });
  });
  reindexOrderItems(db, orderId);
  return getOrder(db, ctx.collectionId, orderId);
}

/**
 * Changes a payment's date, amount, shop order number, receipt, method, note or item; each change
 * is audited with its old and new value. Its request key stays as first sent, so a repeat of the
 * original request is still answered as the same payment, never recorded again.
 */
export function updatePayment(db: Db, ctx: Context, orderId: string, paymentId: string, input: unknown): OrderView {
  const data = parseInput(PaymentPatch, input);
  getOrderRow(db, ctx.collectionId, orderId);
  const before = db
    .select()
    .from(payments)
    .where(and(eq(payments.id, paymentId), eq(payments.orderId, orderId)))
    .get();
  if (!before) throw new CoreError('not_found', msg('orders.suchPaymentOrder'));
  checkReceiptLink(db, orderId, data.receiptLinkId);
  checkPaymentLine(db, orderId, data.orderLineId);
  if (data.leftOutOfSpending && before.kind === 'refund')
    throw invalid('leftOutOfSpending', msg('orders.refundLeftOut'));
  // Nothing sent (the dialog sends only what changed, so Save with no change): nothing to do
  // (Codex review of 02f85bb).
  if (Object.values(data).every((v) => v === undefined)) return getOrder(db, ctx.collectionId, orderId);
  const amountChanged = data.amountMinor !== undefined && data.amountMinor !== before.amountMinor;
  const dateChanged = data.paidOn !== undefined && data.paidOn !== before.paidOn;
  // A payment recorded before request keys were kept is matched on its date and amount: keep
  // those as first recorded, so a repeat of its first request is still the same payment
  // (Codex adversarial and Antigravity reviews of 24178a5).
  const legacyKey =
    before.requestId !== null && before.requestKey === null && (amountChanged || dateChanged)
      ? JSON.stringify(['legacy', before.kind, before.paidOn, before.amountMinor, before.currency])
      : undefined;
  db.transaction((tx) => {
    tx.update(payments)
      .set({ ...data, ...(legacyKey ? { requestKey: legacyKey } : {}) })
      .where(eq(payments.id, paymentId))
      .run();
    // A balance payment addPreorderHistory made up is the person's own once they change its
    // amount: a later preorder added to the order no longer resets or deletes it (Antigravity
    // review of 24178a5).
    if (amountChanged) {
      const madeUp = tx
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.collectionId, ctx.collectionId),
            eq(auditLog.targetType, MADE_UP_BALANCE),
            eq(auditLog.targetId, paymentId),
          ),
        )
        .all();
      if (madeUp.length > 0) {
        writeAudit(tx as unknown as Db, {
          collectionId: ctx.collectionId,
          actor: ctx.actor,
          action: 'delete',
          targetType: MADE_UP_BALANCE,
          targetId: paymentId,
          changes: { amountMinor: [before.amountMinor, data.amountMinor] },
        });
      }
    }
    const changes: Record<string, [unknown, unknown]> = {};
    for (const [k, v] of Object.entries(data)) {
      if (before[k as keyof typeof before] !== v) changes[`payment.${k}`] = [before[k as keyof typeof before], v];
    }
    if (Object.keys(changes).length) {
      writeAudit(tx as unknown as Db, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: 'orders',
        targetId: orderId,
        changes,
      });
    }
  });
  reindexOrderItems(db, orderId);
  return getOrder(db, ctx.collectionId, orderId);
}

/** The items on an order's lines. */
function orderItemIds(db: Db, orderId: string): string[] {
  return db
    .select({ itemId: orderLines.itemId })
    .from(orderLines)
    .where(eq(orderLines.orderId, orderId))
    .all()
    .map((l) => l.itemId)
    .filter((x): x is string => !!x);
}

/** The items an order is about (its lines' items, plus any it just lost), for the search index. */
export function reindexOrderItems(db: Db, orderId: string, also: string[] = []): void {
  const ids = [...new Set([...orderItemIds(db, orderId), ...also])];
  if (ids.length === 0) return;
  const children = db
    .select({ id: items.id })
    .from(items)
    .where(inArray(items.partOfItemId, ids))
    .all()
    .map((r) => r.id);
  reindexItems(db, [...ids, ...children]);
}

export function removePayment(db: Db, ctx: Context, orderId: string, paymentId: string): OrderView {
  getOrderRow(db, ctx.collectionId, orderId);
  const row = db
    .select()
    .from(payments)
    .where(and(eq(payments.id, paymentId), eq(payments.orderId, orderId)))
    .get();
  if (!row) throw new CoreError('not_found', msg('orders.suchPaymentOrder'));
  db.transaction((tx) => {
    tx.delete(payments).where(eq(payments.id, paymentId)).run();
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'orders',
      targetId: orderId,
      changes: { [`payment.${row.kind}`]: [row.amountMinor, null] },
    });
  });
  reindexOrderItems(db, orderId);
  return getOrder(db, ctx.collectionId, orderId);
}

// --- An item's price paid (edited from the item) --------------------------------------

export interface ItemPurchase {
  orderId: string;
  orderNumber: string | null;
  orderedOn: string;
  currency: string;
  lineId: string;
  /** What the line says the item cost (for imports: the sheet's cost column). */
  lineTotalMinor: number;
  /** Shipping, tax and fees allocated to it, minus discount. */
  extrasMinor: number;
  shippingMinor: number;
  taxMinor: number;
  feesMinor: number;
  discountMinor: number;
  retailerName: string | null;
  /** Other items on the same order. */
  otherLines: number;
  /** When the item was preordered on another order and billed on this one (billing.ts). */
  preorderedOn: { orderId: string; orderNumber: string | null } | null;
}

/** The item's purchase line, if it has one. */
export function getItemPurchase(db: Db, collectionId: string, itemId: string): ItemPurchase | null {
  // The live purchase, else a draft one (a draft item's page shows its draft order); never a
  // cancelled one, which may sit beside the order the item was bought on instead (Codex
  // adversarial review of item 7).
  const purchases = orderLinesForItem(db, collectionId, itemId).filter(
    (l) => l.direction === 'purchase' && l.status !== 'cancelled',
  );
  const found = purchases.find((l) => l.status !== 'draft') ?? purchases[0];
  if (!found) return null;
  const order = getOrderRow(db, collectionId, found.orderId);
  const l = found.line;
  const others =
    db.select({ id: orderLines.id }).from(orderLines).where(eq(orderLines.orderId, order.id)).all().length - 1;
  return {
    orderId: order.id,
    orderNumber: order.orderNumber,
    orderedOn: order.orderedOn,
    currency: order.currency,
    lineId: l.id,
    lineTotalMinor: l.lineTotalMinor,
    extrasMinor: l.allocShippingMinor + l.allocTaxMinor + l.allocFeesMinor - l.allocDiscountMinor,
    shippingMinor: l.allocShippingMinor,
    taxMinor: l.allocTaxMinor,
    feesMinor: l.allocFeesMinor,
    discountMinor: l.allocDiscountMinor,
    retailerName: order.retailerId
      ? (db.select({ name: retailers.name }).from(retailers).where(eq(retailers.id, order.retailerId)).get()?.name ??
        null)
      : null,
    otherLines: others,
    preorderedOn: l.fromOrderId
      ? {
          orderId: l.fromOrderId,
          orderNumber:
            db.select({ n: orders.orderNumber }).from(orders).where(eq(orders.id, l.fromOrderId)).get()?.n ?? null,
        }
      : null,
  };
}

const PriceInput = z.strictObject({ amountMinor: amount, currency: currencyCode }).nullable();

/**
 * Sets what an item cost:
 *  - it has a purchase line → that line changes; if the order's total matched its lines
 *    before, the total follows, so imported "opening balance" orders stay consistent;
 *    null removes the line (and an order left empty goes to the trash)
 *  - it has none → the item's own price paid is set (no order is created, decided
 *    2026-11-26: orders are only real purchases, added on the Orders screen)
 */
export function setItemPrice(db: Db, ctx: Context, itemId: string, input: unknown): ItemPurchase | null {
  const price = parseInput(PriceInput, input);
  const item = db
    .select({
      id: items.id,
      partOfItemId: items.partOfItemId,
      acquiredOn: items.acquiredOn,
      deletedAt: items.deletedAt,
      version: items.version,
    })
    .from(items)
    .where(and(eq(items.id, itemId), eq(items.collectionId, ctx.collectionId)))
    .get();
  if (!item || item.deletedAt !== null) throw new CoreError('not_found', msg('orders.suchItemCollection'));
  if (item.partOfItemId) {
    throw new CoreError('validation_failed', msg('orders.itemCamePackSet'), {
      fields: { amountMinor: ['set on the pack'] },
    });
  }
  const current = getItemPurchase(db, ctx.collectionId, itemId);

  if (!current) {
    updateItem(db, ctx, itemId, { version: item.version, pricePaid: price, ...(price ? { costStatus: 'paid' } : {}) });
    return null;
  }

  const order = getOrder(db, ctx.collectionId, current.orderId);
  if (price && price.currency !== order.currency) {
    throw new CoreError('validation_failed', msg('orders.priceCurrency', { currency: order.currency }), {
      fields: { currency: ['different from the order'] },
    });
  }
  const consistent = !order.warnings.some((w) => w.code === 'total_mismatch' || w.code === 'subtotal_mismatch');
  const before = current.lineTotalMinor;
  const after = price?.amountMinor ?? 0;
  const lines = order.lines
    .filter((l) => price || l.id !== current.lineId)
    .map((l) => ({
      id: l.id,
      kind: l.kind,
      itemId: l.itemId,
      productId: l.productId,
      expenseCategoryId: l.expenseCategoryId,
      description: l.description,
      quantity: l.quantity,
      unitPriceMinor: l.id === current.lineId ? Math.round(after / Math.max(1, l.quantity)) : l.unitPriceMinor,
      lineTotalMinor: l.id === current.lineId ? after : l.lineTotalMinor,
    }));
  if (lines.length === 0) {
    // Emptying a draft order would delete it without Discard, which also trashes its draft
    // items and is browser-only (adversarial review 2026-12-09, follow-up to #4).
    if (order.status === 'draft') {
      throw new CoreError('validation_failed', msg('orders.lastItemOnDraft'), { fields: { amountMinor: ['draft'] } });
    }
    deleteOrder(db, ctx, order.id);
    return null;
  }
  updateOrder(db, ctx, order.id, {
    version: order.version,
    lines,
    ...(consistent
      ? {
          totalMinor: order.totalMinor + (after - before),
          ...(order.subtotalMinor !== 0 ? { subtotalMinor: order.subtotalMinor + (after - before) } : {}),
        }
      : {}),
  });
  return getItemPurchase(db, ctx.collectionId, itemId);
}

/** An order's lines as getOrder shows them, in the shape updateOrder takes back. */
function linesAsInput(order: OrderView) {
  return order.lines.map((l) => ({
    id: l.id,
    kind: l.kind,
    itemId: l.itemId,
    productId: l.productId,
    expenseCategoryId: l.expenseCategoryId,
    description: l.description,
    quantity: l.quantity,
    unitPriceMinor: l.unitPriceMinor,
    lineTotalMinor: l.lineTotalMinor,
  }));
}

/** Which of an order's total and subtotal a line change moves (only ones that added up). */
export interface TotalsMoved {
  total: boolean;
  subtotal: boolean;
  /** What the change left them at: undo moves one back only if nobody has typed another since. */
  totalAfter?: number;
  subtotalAfter?: number;
}

function totalsPatch(order: OrderView, delta: number, moved: TotalsMoved) {
  // Still what the change left, or still agreeing with the lines (another import moved it since,
  // Codex review): moved back. A figure typed since that disagrees with the lines stays.
  const agrees = (code: string) => !order.warnings.some((w) => w.code === code);
  const total =
    moved.total &&
    (moved.totalAfter === undefined || moved.totalAfter === order.totalMinor || agrees('total_mismatch'));
  const subtotal =
    moved.subtotal &&
    (moved.subtotalAfter === undefined || moved.subtotalAfter === order.subtotalMinor || agrees('subtotal_mismatch'));
  return {
    ...(total ? { totalMinor: Math.max(0, order.totalMinor + delta) } : {}),
    ...(subtotal ? { subtotalMinor: Math.max(0, order.subtotalMinor + delta) } : {}),
  };
}

/**
 * Adds item lines to an order that already exists: a spreadsheet import puts a preorder on the
 * open order with the same seller and number instead of a second one (2026-12-08). The total
 * grows by the new lines when it added up before; otherwise it's left, as its warning says.
 */
export function appendOrderLines(
  db: Db,
  ctx: Context,
  orderId: string,
  add: { itemId: string; priceMinor: number }[],
): { order: OrderView; moved: TotalsMoved } {
  const order = getOrder(db, ctx.collectionId, orderId);
  // Undo takes back exactly what this moved, never more (Codex review of 1455d33).
  // Total and subtotal each follow on their own, as billing.ts does (Antigravity review); an
  // order with no lines has nothing for its total to agree with, so it's left.
  const has = order.lines.length > 0;
  const moved = {
    total: has && !order.warnings.some((w) => w.code === 'total_mismatch'),
    subtotal: has && order.subtotalMinor !== 0 && !order.warnings.some((w) => w.code === 'subtotal_mismatch'),
  };
  if (add.length === 0) return { order, moved };
  const delta = add.reduce((a, l) => a + l.priceMinor, 0);
  const after = updateOrder(db, ctx, orderId, {
    version: order.version,
    lines: [
      ...linesAsInput(order),
      ...add.map((l) => ({
        kind: 'item' as const,
        itemId: l.itemId,
        quantity: 1,
        unitPriceMinor: l.priceMinor,
        lineTotalMinor: l.priceMinor,
      })),
    ],
    ...totalsPatch(order, delta, moved),
  });
  return { order: after, moved: { ...moved, totalAfter: after.totalMinor, subtotalAfter: after.subtotalMinor } };
}

/**
 * Takes lines off an order (undoing an import that added them). `moved` says which of the
 * total and subtotal adding them moved (appendOrderLines' answer): only those move back.
 */
export function removeOrderLines(
  db: Db,
  ctx: Context,
  orderId: string,
  lineIds: string[],
  moved: TotalsMoved,
): OrderView {
  const order = getOrder(db, ctx.collectionId, orderId);
  const gone = new Set(lineIds);
  const removed = order.lines.filter((l) => gone.has(l.id));
  if (removed.length === 0) return order;
  return updateOrder(db, ctx, orderId, {
    version: order.version,
    lines: linesAsInput(order).filter((l) => !gone.has(l.id)),
    ...totalsPatch(order, -removed.reduce((a, l) => a + l.lineTotalMinor, 0), moved),
  });
}

const PreorderOrderInput = z.strictObject({
  retailerId: id.nullable().optional(),
  orderNumber: text(80).nullable().optional(),
  /** Defaults to today. */
  orderedOn: isoDate.optional(),
  /** The expected price (it can still change when the order is billed: edit the order then). */
  price: z.strictObject({ amountMinor: amount, currency: currencyCode }),
  /** A deposit already paid, in the price's currency. */
  depositMinor: amount.nullable().optional(),
});

/**
 * Puts a preorder that isn't on an order yet on a new open order: one line at the expected
 * price, plus the deposit as a payment, all or nothing. The same shape a spreadsheet import makes
 * for preorder rows, so the preorders list shows the balance still owed.
 */
export function startPreorderOrder(db: Db, ctx: Context, itemId: string, input: unknown): OrderView {
  const data = parseInput(PreorderOrderInput, input);
  const item = db
    .select({ id: items.id, status: items.status, partOfItemId: items.partOfItemId, deletedAt: items.deletedAt })
    .from(items)
    .where(and(eq(items.id, itemId), eq(items.collectionId, ctx.collectionId)))
    .get();
  if (!item || item.deletedAt !== null) throw new CoreError('not_found', msg('orders.suchItemCollection'));
  if (item.status !== 'preordered') {
    throw new CoreError('validation_failed', msg('orders.preorderOnly'), { fields: { status: ['not a preorder'] } });
  }
  if (item.partOfItemId) {
    throw new CoreError('validation_failed', msg('orders.itemCamePackSet'), {
      fields: { price: ['set on the pack'] },
    });
  }
  if (getItemPurchase(db, ctx.collectionId, itemId)) {
    throw new CoreError('validation_failed', msg('orders.preorderAlreadyOnOrder'), {
      fields: { price: ['already on an order'] },
    });
  }
  const deposit = data.depositMinor ?? 0;
  if (deposit > data.price.amountMinor) {
    throw new CoreError('validation_failed', msg('orders.depositOverPrice'), {
      fields: { depositMinor: ['more than the price'] },
    });
  }
  const total = data.price.amountMinor;
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const order = createOrder(t, ctx, {
      orderedOn: data.orderedOn ?? new Date().toISOString().slice(0, 10),
      currency: data.price.currency,
      status: 'open',
      retailerId: data.retailerId ?? null,
      orderNumber: data.orderNumber ?? null,
      subtotalMinor: total,
      totalMinor: total,
      lines: [{ kind: 'item', itemId, quantity: 1, unitPriceMinor: total, lineTotalMinor: total }],
    });
    if (deposit === 0) return order;
    return addPayment(t, ctx, order.id, {
      kind: 'deposit',
      paidOn: order.orderedOn,
      amountMinor: deposit,
      orderLineId: order.lines[0]?.id ?? null,
    });
  });
}

// --- Selling (2.7)-------------------------------------------------------------------

const SaleInput = z.strictObject({
  /** The buyer or marketplace (a retailer entry). */
  retailerId: id.nullable().optional(),
  orderNumber: text(80).nullable().optional(),
  orderedOn: isoDate,
  currency: currencyCode.optional(),
  lines: z
    .array(z.strictObject({ itemId: id, priceMinor: amount }))
    .min(1)
    .max(500),
  /**
   * The loads riding on the sold items that the seller was shown as going along (marked sold
   * with them). Given, the sale is refused if those aren't the loads going along now (§13
   * 2026-12-11).
   */
  loadIds: z.array(id).max(10_000).optional(),
  /** What the buyer paid you for shipping. */
  shippingMinor: amount.default(0),
  /** Tax collected (passed through, not yours). */
  taxMinor: amount.default(0),
  /** Everything taken off your proceeds (platform and payment fees). */
  feesMinor: amount.default(0),
  /** Postage and packing you paid. */
  shippingCostMinor: amount.default(0),
  /** What actually reached your account, if known. */
  netReceivedMinor: amount.nullable().optional(),
  notes: text(4000).nullable().optional(),
});

/** Records a sale and marks its items sold, all or nothing. Items must be owned. */
export function recordSale(db: Db, ctx: Context, input: unknown): OrderView {
  const data = parseInput(SaleInput, input);
  const ids = data.lines.map((l) => l.itemId);
  const rows = db
    .select({ id: items.id, status: items.status, deletedAt: items.deletedAt, trackingMode: items.trackingMode })
    .from(items)
    .where(and(eq(items.collectionId, ctx.collectionId), inArray(items.id, ids)))
    .all();
  for (const itemId of ids) {
    const row = rows.find((r) => r.id === itemId);
    if (!row || row.deletedAt !== null) throw new CoreError('not_found', msg('orders.suchItemCollection'), { itemId });
    // A track lot is sold by the piece (sellTrackPieces), which takes the pieces off its
    // ledger; sold whole here, deleting the sale would credit pieces never taken off
    // (adversarial review 2026-12-09 #6).
    if (row.trackingMode === 'lot') {
      throw new CoreError('validation_failed', msg('orders.saleTrackPieces'), {
        fields: { lines: [`${itemId} is track`] },
        itemId,
      });
    }
    if (row.status !== 'owned') {
      throw new CoreError('validation_failed', msg('orders.ownedItemsSold'), {
        fields: { lines: [`${itemId} is ${row.status}`] },
        itemId,
      });
    }
  }
  const linesTotal = data.lines.reduce((a, l) => a + l.priceMinor, 0);
  const orderId = db.transaction((tx) => {
    const t = tx as unknown as Db;
    if (data.loadIds) {
      const now = loadsGoingAlong(t, ctx.collectionId, ids, 'owned').map((l) => l.id);
      const shown = data.loadIds;
      if (now.length !== shown.length || now.some((x) => !shown.includes(x))) {
        throw new CoreError('version_conflict', msg('orders.saleLoadsChanged'));
      }
    }
    const order = createOrder(
      t,
      ctx,
      {
        direction: 'sale',
        retailerId: data.retailerId ?? null,
        orderNumber: data.orderNumber ?? null,
        orderedOn: data.orderedOn,
        currency: data.currency ?? baseCurrencyOf(t, ctx.collectionId),
        status: 'complete',
        allocationMethod: 'even',
        subtotalMinor: linesTotal,
        shippingMinor: data.shippingMinor,
        taxMinor: data.taxMinor,
        feesMinor: data.feesMinor,
        shippingCostMinor: data.shippingCostMinor,
        netReceivedMinor: data.netReceivedMinor ?? null,
        totalMinor: linesTotal + data.shippingMinor + data.taxMinor,
        notes: data.notes ?? null,
        lines: data.lines.map((l) => ({
          kind: 'item' as const,
          itemId: l.itemId,
          quantity: 1,
          unitPriceMinor: l.priceMinor,
          lineTotalMinor: l.priceMinor,
        })),
      },
      { saleService: true },
    );
    for (const itemId of ids) {
      const current = t.select({ version: items.version }).from(items).where(eq(items.id, itemId)).get();
      // Sold takes the item (and the set's pieces and loads that go with it) off the for-sale list.
      changeItemStatus(t, ctx, itemId, {
        to: 'sold',
        version: current?.version,
        effectiveOn: data.orderedOn,
        cascade: true,
      });
    }
    return order.id;
  });
  return getOrder(db, ctx.collectionId, orderId);
}

export interface ItemSale {
  orderId: string;
  orderedOn: string;
  buyerName: string | null;
  currency: string;
  priceMinor: number;
  proceedsMinor: number;
  gainMinor: number | null;
  baseCurrency: string;
}

/** The item's live sale, if it has one, with its cash in hand and gain. */
export function getItemSale(db: Db, collectionId: string, itemId: string): ItemSale | null {
  // The live sale: a cancelled one gave the item back (pre-beta review 7a).
  const found = orderLinesForItem(db, collectionId, itemId).find(
    (l) => l.direction === 'sale' && l.status !== 'cancelled' && l.status !== 'draft',
  );
  if (!found) return null;
  const order = getOrder(db, collectionId, found.orderId);
  const line = order.lines.find((l) => l.id === found.line.id);
  if (!line) return null;
  return {
    orderId: order.id,
    orderedOn: order.orderedOn,
    buyerName: order.retailerId
      ? (db.select({ name: retailers.name }).from(retailers).where(eq(retailers.id, order.retailerId)).get()?.name ??
        null)
      : null,
    currency: order.currency,
    priceMinor: line.lineTotalMinor,
    proceedsMinor: line.proceedsMinor ?? 0,
    gainMinor: line.gainMinor,
    baseCurrency: order.baseCurrency,
  };
}

const TrackSaleInput = z.strictObject({
  occurredOn: isoDate,
  pieces: z.number().int().positive().max(1_000_000),
  /** Sell loose pieces (default) or the ones flagged for sale. */
  flag: z.enum(['none', 'for_sale']).optional(),
  priceMinor: amount,
  retailerId: id.nullable().optional(),
  currency: currencyCode.optional(),
  shippingMinor: amount.default(0),
  feesMinor: amount.default(0),
  shippingCostMinor: amount.default(0),
  netReceivedMinor: amount.nullable().optional(),
  notes: text(4000).nullable().optional(),
});

/**
 * Sells some pieces of a track lot (decided 2026-11-27): a complete sale order with one line
 * for the lot (quantity = pieces), and the pieces leave the lot's loose bucket linked to that
 * line. The lot stays owned. Its gain uses the lot's average cost per piece (lotCostOfPieces).
 */
export function sellTrackPieces(db: Db, ctx: Context, lotId: string, input: unknown): OrderView {
  const data = parseInput(TrackSaleInput, input);
  const lot = db
    .select({ trackingMode: items.trackingMode, status: items.status, deletedAt: items.deletedAt })
    .from(items)
    .where(and(eq(items.id, lotId), eq(items.collectionId, ctx.collectionId)))
    .get();
  if (!lot || lot.deletedAt !== null) throw new CoreError('not_found', msg('orders.suchItemCollection'), { lotId });
  if (lot.trackingMode !== 'lot' || lot.status !== 'owned') {
    throw new CoreError('validation_failed', msg('orders.ownedTrackLotsSold'), { lotId });
  }
  const orderId = db.transaction((tx) => {
    const t = tx as unknown as Db;
    const order = createOrder(
      t,
      ctx,
      {
        direction: 'sale',
        retailerId: data.retailerId ?? null,
        orderedOn: data.occurredOn,
        currency: data.currency ?? baseCurrencyOf(t, ctx.collectionId),
        status: 'complete',
        allocationMethod: 'even',
        subtotalMinor: data.priceMinor,
        shippingMinor: data.shippingMinor,
        feesMinor: data.feesMinor,
        shippingCostMinor: data.shippingCostMinor,
        netReceivedMinor: data.netReceivedMinor ?? null,
        totalMinor: data.priceMinor + data.shippingMinor,
        notes: data.notes ?? null,
        lines: [
          {
            kind: 'item' as const,
            itemId: lotId,
            quantity: data.pieces,
            unitPriceMinor: Math.round(data.priceMinor / data.pieces),
            lineTotalMinor: data.priceMinor,
          },
        ],
      },
      { saleService: true },
    );
    recordTrackMovement(
      t,
      ctx,
      lotId,
      {
        occurredOn: data.occurredOn,
        from: { bucket: 'loose', flag: data.flag ?? 'none' },
        pieces: data.pieces,
        reason: 'sell',
        orderLineId: order.lines[0]?.id,
      },
      { fromSale: true },
    );
    return order.id;
  });
  return getOrder(db, ctx.collectionId, orderId);
}

const TrackBuyInput = z
  .strictObject({
    occurredOn: isoDate,
    /** Sealed packs, or loose pieces (a show lot): one of the two. */
    packs: z.number().int().positive().max(100_000).optional(),
    pieces: z.number().int().positive().max(100_000).optional(),
    priceMinor: amount,
    retailerId: id.nullable().optional(),
    currency: currencyCode.optional(),
    shippingMinor: amount.default(0),
    taxMinor: amount.default(0),
    orderNumber: text(100).nullable().optional(),
    notes: text(4000).nullable().optional(),
  })
  .refine((b) => (b.packs === undefined) !== (b.pieces === undefined), {
    message: T('orders.buyPacksOrPieces'),
    path: ['packs'],
  });

/**
 * Buys counted track with a price from the Track page (§13 2026-12-11, T4): a complete purchase
 * order with one line for the lot, like Sold with a price makes a sale. The order brings the
 * pieces (syncOrderTrack): packs into Sealed, a show lot's loose pieces into Loose. Without a
 * price, Bought only records the pieces (recordTrackMovement).
 */
export function buyTrackPieces(db: Db, ctx: Context, lotId: string, input: unknown): OrderView {
  const data = parseInput(TrackBuyInput, input);
  const lot = db
    .select({ trackingMode: items.trackingMode, status: items.status, deletedAt: items.deletedAt })
    .from(items)
    .where(and(eq(items.id, lotId), eq(items.collectionId, ctx.collectionId)))
    .get();
  if (!lot || lot.deletedAt !== null) throw new CoreError('not_found', msg('orders.suchItemCollection'), { lotId });
  if (lot.trackingMode !== 'lot' || lot.status !== 'owned') {
    throw new CoreError('validation_failed', msg('orders.ownedTrackLotsBought'), { lotId });
  }
  const loose = data.pieces !== undefined;
  const quantity = (data.pieces ?? data.packs) as number;
  return createOrder(db, ctx, {
    direction: 'purchase',
    retailerId: data.retailerId ?? null,
    orderNumber: data.orderNumber ?? null,
    orderedOn: data.occurredOn,
    currency: data.currency ?? baseCurrencyOf(db, ctx.collectionId),
    status: 'complete',
    subtotalMinor: data.priceMinor,
    shippingMinor: data.shippingMinor,
    taxMinor: data.taxMinor,
    totalMinor: data.priceMinor + data.shippingMinor + data.taxMinor,
    notes: data.notes ?? null,
    lines: [
      {
        kind: 'item' as const,
        itemId: lotId,
        quantity,
        unitPriceMinor: Math.round(data.priceMinor / quantity),
        lineTotalMinor: data.priceMinor,
        arrivesLoose: loose,
      },
    ],
  });
}
