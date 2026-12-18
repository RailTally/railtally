// Billing preorders on another order (decided 2026-12-04, maintainer request).
//
// A shop often takes a preorder on one order and bills each item later, when it ships, on an
// order of its own with its own shipping and tax (Trainworld does). An item still has exactly
// one purchase line, so its cost is never counted twice: billing *moves* the item's line from
// the preorder order to the order that billed it.
//
//  - The moved line keeps its id and remembers the preorder order (`order_lines.from_order_id`),
//    so both order pages can link to each other. A line moved twice keeps the first preorder.
//  - Payments tied to the line (its deposit) move with it; their `reference` is set to the
//    preorder's order number when empty. Payments for the whole preorder order stay on it,
//    unless no line is left on it: then they move too (nothing is left for them to pay for).
//  - The preorder order loses the line's price from its subtotal and total when they added
//    up before (as setItemPrice does), and its status follows what is still waiting:
//    complete when nothing is left waiting, partly received otherwise.
//  - The line takes its share of the preorder order's discount, shipping, tax and fees with it
//    (2026-12-05, maintainer request: a coupon on a preorder deposit). The share is what the
//    line carried on the preorder order; the last line to leave takes whatever is left. The
//    preorder order's amounts go down by it, and on the billing order the share is folded into
//    the moved line's total (2026-12-08, Codex review #8: added to that order's own discount or
//    shipping, it was spread over its other items too). Each order's subtotal and total follow
//    when they added up before. So every item keeps its part of a coupon wherever it is billed,
//    and neither the items left behind nor the billing order's other items take it on.
//  - The billing order can be a new order (number, date, shipping, tax...), an existing one,
//    or the same order (the price is updated and any extra shipping or tax charged at billing
//    is added to it). The new price per item is optional: the preorder price is kept.
//  - Only items on an open or partly received purchase order, and only preordered or owned
//    items. An item on no order yet can be billed on a new or existing order with its price.

import type { Db } from '@railtally/db';
import { attachmentLinks, auditLog, items, orderLines, orders, payments } from '@railtally/db/schema';
import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import { type Context, id } from '../common.ts';
import { CoreError } from '../errors.ts';
import { linkAttachment } from '../files/service.ts';
import { msg } from '../messages.ts';
import { isoDate, parseInput, text } from '../validation.ts';
import {
  addPayment,
  balanceDue,
  baseCurrencyOf,
  createOrder,
  getItemPurchase,
  getOrder,
  type OrderLineRow,
  type OrderView,
  reindexOrderItems,
  updateOrder,
} from './service.ts';

const amount = z.number().int().min(0).max(1_000_000_000_000);

const extras = {
  shippingMinor: amount.optional(),
  taxMinor: amount.optional(),
  feesMinor: amount.optional(),
};

export const BillTarget = z.discriminatedUnion('kind', [
  /** Billed on the order the items are already on: update prices, add what was charged now. */
  z.strictObject({ kind: z.literal('same'), ...extras }),
  /** Billed on an order that is already entered. Its own totals are left as they are. */
  z.strictObject({
    kind: z.literal('existing'),
    orderId: id,
    /** Its totals already include these items (saved from the order form): leave them alone. */
    keepTotals: z.boolean().optional(),
  }),
  /** Billed on a new order, linked back to the preorder. */
  z.strictObject({
    kind: z.literal('new'),
    retailerId: id.nullable().optional(),
    orderNumber: text(80).nullable().optional(),
    orderedOn: isoDate,
    ...extras,
    discountMinor: amount.optional(),
    /** As charged; defaults to prices + shipping + tax + fees − discount. */
    totalMinor: amount.optional(),
  }),
]);
export type BillTargetInput = z.infer<typeof BillTarget>;

export const BillInput = z.strictObject({
  items: z
    .array(
      z.strictObject({
        itemId: id,
        /** What the item was billed at; defaults to its current line price. */
        priceMinor: amount.optional(),
      }),
    )
    .min(1)
    .max(500),
  target: BillTarget,
});

type Extras = { shippingMinor: number; taxMinor: number; feesMinor: number; discountMinor: number };
const NO_EXTRAS: Extras = { shippingMinor: 0, taxMinor: 0, feesMinor: 0, discountMinor: 0 };
const plus = (a: Extras, b: Extras): Extras => ({
  shippingMinor: a.shippingMinor + b.shippingMinor,
  taxMinor: a.taxMinor + b.taxMinor,
  feesMinor: a.feesMinor + b.feesMinor,
  discountMinor: a.discountMinor + b.discountMinor,
});
const minus = (a: Extras, b: Extras): Extras => ({
  shippingMinor: a.shippingMinor - b.shippingMinor,
  taxMinor: a.taxMinor - b.taxMinor,
  feesMinor: a.feesMinor - b.feesMinor,
  discountMinor: a.discountMinor - b.discountMinor,
});
/** What the extras add to an order's total (the discount takes away). */
const net = (e: Extras) => e.shippingMinor + e.taxMinor + e.feesMinor - e.discountMinor;
const hasAny = (e: Extras) => e.shippingMinor !== 0 || e.taxMinor !== 0 || e.feesMinor !== 0 || e.discountMinor !== 0;

interface Found {
  itemId: string;
  priceMinor: number | undefined;
  line: OrderLineRow | null;
  order: typeof orders.$inferSelect | null;
}

/** An order line as updateOrder takes it, keeping the line's id. */
function asInput(l: OrderLineRow, priceMinor?: number) {
  const total = priceMinor ?? l.lineTotalMinor;
  return {
    id: l.id,
    kind: l.kind,
    itemId: l.itemId,
    productId: l.productId,
    expenseCategoryId: l.expenseCategoryId,
    description: l.description,
    quantity: l.quantity,
    unitPriceMinor: priceMinor === undefined ? l.unitPriceMinor : Math.round(total / Math.max(1, l.quantity)),
    lineTotalMinor: total,
  };
}

// Subtotal and total each follow a change only when that one added up before, judged on its
// own (§13 2026-12-08 (7); adversarial review 2026-12-09 #7).
// An order with no lines is never checked for a total mismatch, so its total (typed from a
// receipt whose items aren't entered yet) is left as it is.
const totalAdds = (o: OrderView) => o.lines.length > 0 && !o.warnings.some((w) => w.code === 'total_mismatch');
const subtotalAdds = (o: OrderView) => !o.warnings.some((w) => w.code === 'subtotal_mismatch');

/** Each item's live purchase line and its order (null when it has none). */
function findLines(db: Db, ctx: Context, wanted: { itemId: string; priceMinor?: number }[]): Found[] {
  const ids = wanted.map((w) => w.itemId);
  const rows = db
    .select({ id: items.id, status: items.status, deletedAt: items.deletedAt, partOfItemId: items.partOfItemId })
    .from(items)
    .where(and(eq(items.collectionId, ctx.collectionId), inArray(items.id, ids)))
    .all();
  const lines = db
    .select({ line: orderLines, order: orders })
    .from(orderLines)
    .innerJoin(orders, eq(orders.id, orderLines.orderId))
    .where(
      and(
        eq(orderLines.collectionId, ctx.collectionId),
        inArray(orderLines.itemId, ids),
        eq(orders.direction, 'purchase'),
        isNull(orders.deletedAt),
        // A cancelled order no longer holds its items (pre-beta review 7a; Antigravity review).
        ne(orders.status, 'cancelled'),
      ),
    )
    .all();
  return wanted.map((w) => {
    const item = rows.find((r) => r.id === w.itemId);
    if (!item || item.deletedAt !== null) {
      throw new CoreError('not_found', msg('orders.suchItemCollection'), { itemId: w.itemId });
    }
    if (item.partOfItemId) {
      throw new CoreError('validation_failed', msg('orders.itemCamePackSet'), { itemId: w.itemId });
    }
    if (item.status !== 'preordered' && item.status !== 'owned') {
      throw new CoreError('validation_failed', msg('orders.billItemNotPreorder'), { itemId: w.itemId });
    }
    const hit = lines.find((l) => l.line.itemId === w.itemId);
    if (hit && hit.order.status !== 'open' && hit.order.status !== 'partially_received') {
      throw new CoreError('validation_failed', msg('orders.billSourceNotOpen'), {
        itemId: w.itemId,
        orderId: hit.order.id,
      });
    }
    return { itemId: w.itemId, priceMinor: w.priceMinor, line: hit?.line ?? null, order: hit?.order ?? null };
  });
}

/**
 * Bills items on another order (or the same one; see the top of this file). Returns the order
 * they're billed on. All or nothing.
 */
export function billItems(db: Db, ctx: Context, input: unknown): OrderView {
  const data = parseInput(BillInput, input);
  const found = findLines(db, ctx, data.items);
  const target = data.target;
  const sources = [...new Map(found.flatMap((f) => (f.order ? [[f.order.id, f.order]] : []))).values()];

  if (target.kind === 'same') {
    const only = sources[0];
    if (sources.length !== 1 || !only || found.some((f) => !f.line)) {
      throw new CoreError('validation_failed', msg('orders.billSameOneOrder'), {
        fields: { target: ['several orders'] },
      });
    }
    return billOnSameOrder(db, ctx, only.id, found, target);
  }

  for (const f of found) {
    if (!f.line && f.priceMinor === undefined) {
      throw new CoreError('validation_failed', msg('orders.billNeedsPrice'), { itemId: f.itemId });
    }
  }
  let existing: typeof orders.$inferSelect | undefined;
  if (target.kind === 'existing') {
    existing = db
      .select()
      .from(orders)
      .where(and(eq(orders.id, target.orderId), eq(orders.collectionId, ctx.collectionId)))
      .get();
    if (!existing || existing.deletedAt !== null) {
      throw new CoreError('not_found', msg('orders.suchOrderCollection'), { orderId: target.orderId });
    }
    if (existing.direction !== 'purchase' || existing.status === 'cancelled' || existing.status === 'draft') {
      throw new CoreError('validation_failed', msg('orders.billTargetNotOpen'), { orderId: target.orderId });
    }
  }
  const currency = existing?.currency ?? sources[0]?.currency ?? null;
  if (sources.some((s) => s.currency !== currency)) {
    throw new CoreError('validation_failed', msg('orders.billCurrency'), { fields: { target: ['currency'] } });
  }
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    let targetId: string;
    if (target.kind === 'new') {
      const prices = found.map((f) => f.priceMinor ?? f.line?.lineTotalMinor ?? 0).reduce((a, b) => a + b, 0);
      const shipping = target.shippingMinor ?? 0;
      const tax = target.taxMinor ?? 0;
      const fees = target.feesMinor ?? 0;
      const discount = target.discountMinor ?? 0;
      const retailers = [...new Set(sources.map((s) => s.retailerId))];
      const newCurrency = currency ?? baseCurrencyOf(t, ctx.collectionId);
      // A foreign preorder keeps its rate on the billing order, so its cost stays known
      // (Codex review #27). Only when the preorder orders agree on one rate.
      const rates = [...new Set(sources.map((s) => s.fxRateToBase))];
      const rate = newCurrency !== baseCurrencyOf(t, ctx.collectionId) && rates.length === 1 ? rates[0] : null;
      targetId = createOrder(t, ctx, {
        orderedOn: target.orderedOn,
        // No preorder order to take the currency from: the collection's.
        currency: newCurrency,
        ...(rate != null ? { fxRateToBase: rate } : {}),
        status: 'open',
        retailerId: target.retailerId !== undefined ? target.retailerId : retailers.length === 1 ? retailers[0] : null,
        orderNumber: target.orderNumber ?? null,
        subtotalMinor: prices,
        shippingMinor: shipping,
        taxMinor: tax,
        feesMinor: fees,
        discountMinor: discount,
        totalMinor: target.totalMinor ?? prices + shipping + tax + fees - discount,
        lines: [],
      }).id;
    } else {
      targetId = (existing as typeof orders.$inferSelect).id;
    }

    // Before anything moves: whether each order's numbers add up (then they follow the move).
    const sourceBefore = new Map(
      sources.filter((s) => s.id !== targetId).map((s) => [s.id, getOrder(t, ctx.collectionId, s.id)]),
    );
    const targetBefore = getOrder(t, ctx.collectionId, targetId);

    // Move the lines, and the payments tied to them.
    const moving = found.filter((f) => f.line && f.order && f.order.id !== targetId);
    moving.forEach((f, i) => {
      const line = f.line as OrderLineRow;
      const from = f.order as typeof orders.$inferSelect;
      t.update(orderLines)
        .set({
          orderId: targetId,
          fromOrderId: line.fromOrderId ?? from.id,
          // It ships with the order that bills it (§13 2026-12-18).
          shipsLater: false,
          lineNo: 1_000_000 + i, // after the order's own lines; renumbered below
        })
        .where(eq(orderLines.id, line.id))
        .run();
      for (const p of t.select().from(payments).where(eq(payments.orderLineId, line.id)).all()) {
        t.update(payments)
          .set({
            orderId: targetId,
            reference: p.reference ?? from.orderNumber,
            receiptLinkId: receiptOn(t, ctx, p.receiptLinkId, targetId),
          })
          .where(eq(payments.id, p.id))
          .run();
      }
      writeAudit(t, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: 'order_lines',
        targetId: line.id,
        changes: { orderId: [from.id, targetId] },
      });
    });

    // The preorder orders: without the moved lines, and without their share of the extras.
    // What each moved line carries away, by line id.
    const carried = new Map<string, Extras>();
    for (const [sourceId, before] of sourceBefore) {
      const left = t
        .select()
        .from(orderLines)
        .where(eq(orderLines.orderId, sourceId))
        .orderBy(asc(orderLines.lineNo))
        .all();
      const leaving = moving.filter((f) => f.order?.id === sourceId);
      const gone = leaving.reduce((sum, f) => sum + (f.line?.lineTotalMinor ?? 0), 0);
      // Each line its own share; when none is left, the last one also takes what rounding left over.
      leaving.forEach((f) => {
        const l = f.line as OrderLineRow;
        carried.set(l.id, {
          shippingMinor: l.allocShippingMinor,
          taxMinor: l.allocTaxMinor,
          feesMinor: l.allocFeesMinor,
          discountMinor: l.allocDiscountMinor,
        });
      });
      const lastLeaving = leaving.at(-1)?.line?.id;
      if (left.length === 0 && lastLeaving) {
        const allocated = leaving.reduce<Extras>(
          (sum, f) => plus(sum, carried.get(f.line?.id as string) ?? NO_EXTRAS),
          NO_EXTRAS,
        );
        const whole: Extras = {
          shippingMinor: before.shippingMinor,
          taxMinor: before.taxMinor,
          feesMinor: before.feesMinor,
          discountMinor: before.discountMinor,
        };
        carried.set(lastLeaving, plus(carried.get(lastLeaving) ?? NO_EXTRAS, minus(whole, allocated)));
      }
      const share = leaving.reduce<Extras>(
        (sum, f) => plus(sum, carried.get(f.line?.id as string) ?? NO_EXTRAS),
        NO_EXTRAS,
      );
      if (left.length === 0) {
        const number = sourceBefore.get(sourceId)?.orderNumber ?? null;
        for (const p of t.select().from(payments).where(eq(payments.orderId, sourceId)).all()) {
          t.update(payments)
            .set({
              orderId: targetId,
              reference: p.reference ?? number,
              receiptLinkId: receiptOn(t, ctx, p.receiptLinkId, targetId),
            })
            .where(eq(payments.id, p.id))
            .run();
        }
      }
      const leftItems = left.map((l) => l.itemId).filter((x): x is string => !!x);
      const waiting =
        leftItems.length === 0
          ? 0
          : t
              .select({ id: items.id })
              .from(items)
              .where(and(inArray(items.id, leftItems), eq(items.status, 'preordered'), isNull(items.deletedAt)))
              .all().length;
      updateOrder(t, ctx, sourceId, {
        version: before.version,
        lines: left.map((l) => asInput(l)),
        status: waiting === 0 ? 'complete' : 'partially_received',
        shippingMinor: before.shippingMinor - share.shippingMinor,
        taxMinor: before.taxMinor - share.taxMinor,
        feesMinor: before.feesMinor - share.feesMinor,
        discountMinor: before.discountMinor - share.discountMinor,
        ...(totalAdds(before) ? { totalMinor: Math.max(0, before.totalMinor - gone - net(share)) } : {}),
        ...(subtotalAdds(before) && before.subtotalMinor !== 0
          ? { subtotalMinor: Math.max(0, before.subtotalMinor - gone) }
          : {}),
      });
    }

    // The billing order: its lines (moved ones last), new prices, and new item lines.
    const now = t
      .select()
      .from(orderLines)
      .where(eq(orderLines.orderId, targetId))
      .orderBy(asc(orderLines.lineNo))
      .all();
    const priceOf = new Map(found.filter((f) => f.line).map((f) => [f.line?.id as string, f.priceMinor]));
    const added = found
      .filter((f) => !f.line)
      .map((f) => ({
        kind: 'item' as const,
        itemId: f.itemId,
        quantity: 1,
        unitPriceMinor: f.priceMinor ?? 0,
        lineTotalMinor: f.priceMinor ?? 0,
        // It ships with this order, although the item is still preordered until it is received
        // (Codex adversarial review of 10468b1).
        shipsLater: false,
      }));
    const lines = [...now.map((l) => asInput(l, priceOf.get(l.id))), ...added];
    const grew = lines.reduce((sum, l) => sum + l.lineTotalMinor, 0) - targetBefore.linesTotalMinor;
    const fresh = getOrder(t, ctx.collectionId, targetId);
    updateOrder(t, ctx, targetId, {
      version: fresh.version,
      lines,
      // A new order was given its totals already; an existing one follows only if it added up.
      ...(target.kind === 'existing' && !target.keepTotals && totalAdds(targetBefore)
        ? { totalMinor: Math.max(0, targetBefore.totalMinor + grew) }
        : {}),
      ...(target.kind === 'existing' &&
      !target.keepTotals &&
      subtotalAdds(targetBefore) &&
      targetBefore.subtotalMinor !== 0
        ? { subtotalMinor: Math.max(0, targetBefore.subtotalMinor + grew) }
        : {}),
    });
    // The extras the moved lines carried from their preorder orders, folded into their own
    // line totals so they stay with those items (Codex review #8).
    if ([...carried.values()].some(hasAny)) {
      const o = getOrder(t, ctx.collectionId, targetId);
      // Subtotal and total each follow on their own: a total that didn't add up (the shop's
      // own figure) mustn't leave a subtotal that matched its lines behind (Antigravity review).
      let grewBy = 0;
      const withShare = t
        .select()
        .from(orderLines)
        .where(eq(orderLines.orderId, targetId))
        .orderBy(asc(orderLines.lineNo))
        .all()
        .map((l) => {
          const e = carried.get(l.id);
          if (!e || !hasAny(e)) return asInput(l);
          // A coupon bigger than the line can't take the line below zero.
          const total = Math.max(0, l.lineTotalMinor + net(e));
          grewBy += total - l.lineTotalMinor;
          return asInput(l, total);
        });
      updateOrder(t, ctx, targetId, {
        version: o.version,
        lines: withShare,
        ...(totalAdds(o) ? { totalMinor: Math.max(0, o.totalMinor + grewBy) } : {}),
        ...(subtotalAdds(o) && o.subtotalMinor !== 0 ? { subtotalMinor: Math.max(0, o.subtotalMinor + grewBy) } : {}),
      });
    }

    return getOrder(t, ctx.collectionId, targetId);
  });
}

/**
 * A moving payment's receipt, as one of the billing order's files: the same file linked to
 * that order too (once), so the receipt stays with the payment (Codex review #32). The link
 * on the preorder order stays: it's that order's receipt as well.
 */
function receiptOn(t: Db, ctx: Context, linkId: string | null, orderId: string): string | null {
  if (!linkId) return null;
  const link = t.select().from(attachmentLinks).where(eq(attachmentLinks.id, linkId)).get();
  if (!link) return null;
  // linkAttachment reuses the order's link to the same file if it has one, and audits a new one.
  return linkAttachment(t, ctx, link.attachmentId, {
    target: 'order',
    targetId: orderId,
    tag: link.tag,
    caption: link.caption,
  }).id;
}

/** Same order: new prices, plus shipping, tax and fees charged at billing added to the order. */
function billOnSameOrder(
  db: Db,
  ctx: Context,
  orderId: string,
  found: Found[],
  target: { shippingMinor?: number; taxMinor?: number; feesMinor?: number },
): OrderView {
  const order = getOrder(db, ctx.collectionId, orderId);
  const priceOf = new Map(found.map((f) => [f.line?.id as string, f.priceMinor]));
  const delta = order.lines.reduce((sum, l) => {
    const p = priceOf.get(l.id);
    return p === undefined ? sum : sum + p - l.lineTotalMinor;
  }, 0);
  const more = (target.shippingMinor ?? 0) + (target.taxMinor ?? 0) + (target.feesMinor ?? 0);
  // Shipping charged now is for what arrives now: those lines stop shipping later, so the
  // order's shipping spreads over them too (Antigravity review of 10468b1). With no shipping
  // charged, they keep it: the first shipping was for the other lines.
  const shipsNow = (target.shippingMinor ?? 0) > 0;
  return updateOrder(db, ctx, orderId, {
    version: order.version,
    lines: order.lines.map((l) => ({
      ...asInput(l, priceOf.get(l.id)),
      ...(shipsNow && priceOf.has(l.id) ? { shipsLater: false } : {}),
    })),
    shippingMinor: order.shippingMinor + (target.shippingMinor ?? 0),
    taxMinor: order.taxMinor + (target.taxMinor ?? 0),
    feesMinor: order.feesMinor + (target.feesMinor ?? 0),
    ...(totalAdds(order) ? { totalMinor: Math.max(0, order.totalMinor + delta + more) } : {}),
    ...(subtotalAdds(order) && order.subtotalMinor !== 0
      ? { subtotalMinor: Math.max(0, order.subtotalMinor + delta) }
      : {}),
  });
}

// --- A preorder added afterwards (2026-12-17, maintainer request) ----------------------------
//
// An item entered as bought, on the order that billed it, can be given the preorder order it
// was taken on, without deleting and re-adding it. The result is what billing would have left:
//  - the item's purchase line stays where it is and remembers the preorder order
//    (`order_lines.from_order_id`), so the item and both orders link to each other;
//  - the deposit, if given, is a `deposit` payment for that line on the billing order, with the
//    preorder's number as its shop order number (billing moves a line's deposit the same way);
//  - the preorder order is a new one (complete, no lines, nothing owed: what billing leaves
//    once its last line has moved) or one already entered, whose status follows what is still
//    waiting on it, as billing does; if it has no lines, its payments (a deposit entered on
//    its own) move to the billing order, as billing moves them when the last line leaves;
//  - when the billing order was entered at the balance only, `addDepositToPrice` raises the
//    line by the deposit; the order's subtotal and total follow when they added up before.
// The item's status history is not changed: it never shows as having been preordered.

export const PreorderHistoryInput = z.strictObject({
  preorder: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('existing'), orderId: id }),
    z.strictObject({
      kind: z.literal('new'),
      orderNumber: text(80).nullable().optional(),
      orderedOn: isoDate,
      /** Defaults to the billing order's shop. */
      retailerId: id.nullable().optional(),
    }),
  ]),
  deposit: z
    .strictObject({
      amountMinor: amount.min(1),
      /** Defaults to the preorder order's date. */
      paidOn: isoDate.optional(),
    })
    .optional(),
  /** The billing order holds only the balance: raise the item's price by the deposit. */
  addDepositToPrice: z.boolean().optional(),
});

/**
 * Audit target type marking a balance payment addPreorderHistory recorded itself ('create'). A
 * 'delete' entry means the person changed its amount since: it is theirs, no longer made up.
 */
export const MADE_UP_BALANCE = 'preorder_history_balance';

const BOUGHT = new Set(['owned', 'sold', 'traded', 'given_away', 'lost', 'disposed']);

/** Gives a bought item the preorder order it was taken on. Returns the order it was billed on. */
export function addPreorderHistory(db: Db, ctx: Context, itemId: string, input: unknown): OrderView {
  const data = parseInput(PreorderHistoryInput, input);
  const item = db
    .select({
      id: items.id,
      status: items.status,
      deletedAt: items.deletedAt,
      partOfItemId: items.partOfItemId,
      trackingMode: items.trackingMode,
    })
    .from(items)
    .where(and(eq(items.id, itemId), eq(items.collectionId, ctx.collectionId)))
    .get();
  if (!item || item.deletedAt !== null) throw new CoreError('not_found', msg('orders.suchItemCollection'));
  if (item.partOfItemId) throw new CoreError('validation_failed', msg('orders.itemCamePackSet'));
  // Counted track is never preordered (§13 2026-12-11), and may be bought on several orders.
  if (item.trackingMode === 'lot') throw new CoreError('validation_failed', msg('orders.preorderHistoryLot'));
  if (!BOUGHT.has(item.status)) throw new CoreError('validation_failed', msg('orders.preorderHistoryStatus'));
  const purchase = getItemPurchase(db, ctx.collectionId, itemId);
  if (!purchase) throw new CoreError('validation_failed', msg('orders.preorderHistoryNoOrder'));
  if (purchase.preorderedOn) throw new CoreError('validation_failed', msg('orders.preorderHistoryAlready'));
  const billing = getOrder(db, ctx.collectionId, purchase.orderId);
  if (billing.status === 'draft') throw new CoreError('validation_failed', msg('orders.preorderHistoryDraft'));

  let existing: typeof orders.$inferSelect | undefined;
  /** The deposit an existing preorder order with no lines holds on its own: it moves over. */
  let lone: typeof payments.$inferSelect | undefined;
  if (data.preorder.kind === 'existing') {
    const wanted = data.preorder.orderId;
    existing = db
      .select()
      .from(orders)
      .where(and(eq(orders.id, wanted), eq(orders.collectionId, ctx.collectionId)))
      .get();
    if (!existing || existing.deletedAt !== null) {
      throw new CoreError('not_found', msg('orders.suchOrderCollection'), { orderId: wanted });
    }
    if (existing.id === billing.id) {
      throw new CoreError('validation_failed', msg('orders.preorderHistorySameOrder'), {
        fields: { orderId: ['same order'] },
      });
    }
    if (existing.direction !== 'purchase' || existing.status === 'cancelled' || existing.status === 'draft') {
      throw new CoreError('validation_failed', msg('orders.preorderHistoryOrderNotUsable'), {
        fields: { orderId: ['not usable'] },
      });
    }
    if (existing.currency !== billing.currency) {
      throw new CoreError('validation_failed', msg('orders.preorderHistoryCurrency'), {
        fields: { orderId: ['currency'] },
      });
    }
    const hasLines = db.select({ id: orderLines.id }).from(orderLines).where(eq(orderLines.orderId, existing.id)).get();
    if (!hasLines) {
      // Only one plain deposit is clearly this item's (Codex review of fa69cf9): other payments,
      // refunds or several deposits on it are left for the person to sort out first.
      const pays = db.select().from(payments).where(eq(payments.orderId, existing.id)).all();
      if (pays.length > 1 || (pays[0] && pays[0].kind !== 'deposit')) {
        throw new CoreError('validation_failed', msg('orders.preorderHistoryUnclearPayments'), {
          fields: { orderId: ['payments'] },
        });
      }
      lone = pays[0];
    }
  }
  if (lone && data.deposit) {
    throw new CoreError('validation_failed', msg('orders.preorderHistoryDepositTwice'), {
      fields: { deposit: ['already on the preorder order'] },
    });
  }
  /** The deposit that ends up tied to the item: typed now, or moved from the preorder order. */
  const depositMinor = data.deposit?.amountMinor ?? (lone && lone.currency === billing.currency ? lone.amountMinor : 0);
  if (data.addDepositToPrice && depositMinor === 0) {
    throw new CoreError('validation_failed', msg('orders.preorderHistoryNoDeposit'), {
      fields: { deposit: ['none'] },
    });
  }
  // A billing order that owed nothing (paid in full, or complete with no payments recorded) stays
  // settled: a deposit added to it isn't money still owed (Codex review of fa69cf9).
  const settled = billing.balanceDueMinor <= 0;
  // Balance payments this made up for an earlier item on the same order (marked in the audit log,
  // never ones the person entered): worked out again with this deposit, so money isn't counted
  // twice when a second item's deposit comes in (Codex review of 28ba957).
  const marks = db
    .select({ id: auditLog.targetId, action: auditLog.action })
    .from(auditLog)
    .where(and(eq(auditLog.collectionId, ctx.collectionId), eq(auditLog.targetType, MADE_UP_BALANCE)))
    .all();
  // Less those whose amount the person changed since (updatePayment): theirs now.
  const released = new Set(marks.filter((m) => m.action === 'delete').map((m) => m.id));
  const madeUp = new Set(marks.filter((m) => m.action === 'create' && !released.has(m.id)).map((m) => m.id));
  const earlier = billing.payments.filter((p) => p.kind === 'balance' && madeUp.has(p.id));

  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    let preorder: { id: string; orderNumber: string | null; orderedOn: string };
    if (data.preorder.kind === 'new') {
      const made = createOrder(t, ctx, {
        orderedOn: data.preorder.orderedOn,
        currency: billing.currency,
        ...(billing.fxRateToBase != null ? { fxRateToBase: billing.fxRateToBase } : {}),
        // What billing leaves once the last line has moved: nothing waiting, nothing owed.
        status: 'complete',
        retailerId: data.preorder.retailerId !== undefined ? data.preorder.retailerId : billing.retailerId,
        orderNumber: data.preorder.orderNumber ?? null,
        subtotalMinor: 0,
        totalMinor: 0,
        lines: [],
      });
      preorder = { id: made.id, orderNumber: made.orderNumber, orderedOn: made.orderedOn };
    } else {
      const o = existing as typeof orders.$inferSelect;
      preorder = { id: o.id, orderNumber: o.orderNumber, orderedOn: o.orderedOn };
      const view = getOrder(t, ctx.collectionId, o.id);
      if (view.lines.length === 0) {
        // Its deposit moves to the item's line on the billing order, as billing moves a line's
        // deposit. The order is left as billing leaves one with nothing on it: complete, and its
        // total 0, so spending doesn't count the deposit apart from the item (Antigravity review).
        if (lone) {
          t.update(payments)
            .set({
              orderId: billing.id,
              orderLineId: purchase.lineId,
              reference: lone.reference ?? o.orderNumber,
              receiptLinkId: receiptOn(t, ctx, lone.receiptLinkId, billing.id),
            })
            .where(eq(payments.id, lone.id))
            .run();
        }
        updateOrder(t, ctx, o.id, {
          version: view.version,
          ...(o.status === 'open' || o.status === 'partially_received' ? { status: 'complete' } : {}),
          subtotalMinor: 0,
          totalMinor: 0,
        });
      } else if (o.status === 'open' || o.status === 'partially_received') {
        // Its status follows what is still waiting on it, as when billing moves a line out.
        const waiting = view.lines.filter((l) => l.itemStatus === 'preordered').length;
        const status = waiting === 0 ? 'complete' : 'partially_received';
        if (status !== o.status) updateOrder(t, ctx, o.id, { version: view.version, status });
      }
    }

    t.update(orderLines).set({ fromOrderId: preorder.id }).where(eq(orderLines.id, purchase.lineId)).run();
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'order_lines',
      targetId: purchase.lineId,
      changes: { fromOrderId: [null, preorder.id] },
    });

    if (data.addDepositToPrice) {
      const before = getOrder(t, ctx.collectionId, billing.id);
      const lines = t
        .select()
        .from(orderLines)
        .where(eq(orderLines.orderId, billing.id))
        .orderBy(asc(orderLines.lineNo))
        .all()
        .map((l) => (l.id === purchase.lineId ? asInput(l, l.lineTotalMinor + depositMinor) : asInput(l)));
      updateOrder(t, ctx, billing.id, {
        version: before.version,
        lines,
        ...(totalAdds(before) ? { totalMinor: before.totalMinor + depositMinor } : {}),
        ...(subtotalAdds(before) && before.subtotalMinor !== 0
          ? { subtotalMinor: before.subtotalMinor + depositMinor }
          : {}),
      });
    }
    const deposit = data.deposit;
    if (deposit) {
      addPayment(t, ctx, billing.id, {
        kind: 'deposit',
        paidOn: deposit.paidOn ?? preorder.orderedOn,
        amountMinor: deposit.amountMinor,
        currency: billing.currency,
        reference: preorder.orderNumber,
        orderLineId: purchase.lineId,
      });
    }
    // Was settled, now shows money owed: the rest was paid when it was billed (what the
    // shop's balance order charged), recorded as the balance. One made up before is replaced.
    if (settled) {
      // What is owed without the balance made up before. That payment is changed in place, so a
      // receipt or note the person put on it stays (Codex review of 44a0fc6).
      const after = getOrder(t, ctx.collectionId, billing.id);
      // Worked out by balanceDue itself with those left out: refunds are sorted by what was
      // overpaid, so adding the old amount back isn't the same (Codex review of 6b92855).
      const gone = new Set(earlier.map((p) => p.id));
      const owed = balanceDue(
        after,
        after.payments.filter((p) => !gone.has(p.id)),
      );
      const [keep, ...extra] = owed > 0 ? earlier : [undefined, ...earlier];
      for (const p of extra) {
        if (!p) continue;
        // Nothing left to make up (the deposits now cover it): the made-up payment goes.
        t.delete(payments).where(eq(payments.id, p.id)).run();
        writeAudit(t, {
          collectionId: ctx.collectionId,
          actor: ctx.actor,
          action: 'update',
          targetType: 'orders',
          targetId: billing.id,
          changes: { 'payment.balance': [p.amountMinor, null] },
        });
      }
      if (keep && keep.amountMinor !== owed) {
        t.update(payments).set({ amountMinor: owed }).where(eq(payments.id, keep.id)).run();
        writeAudit(t, {
          collectionId: ctx.collectionId,
          actor: ctx.actor,
          action: 'update',
          targetType: 'orders',
          targetId: billing.id,
          changes: { 'payment.balance': [keep.amountMinor, owed] },
        });
      } else if (!keep && owed > 0) {
        const before = new Set(after.payments.map((p) => p.id));
        const withBalance = addPayment(t, ctx, billing.id, {
          kind: 'balance',
          paidOn: billing.orderedOn,
          amountMinor: owed,
          currency: billing.currency,
          reference: billing.orderNumber,
        });
        const made = withBalance.payments.find((p) => !before.has(p.id));
        if (made) {
          writeAudit(t, {
            collectionId: ctx.collectionId,
            actor: ctx.actor,
            action: 'create',
            targetType: MADE_UP_BALANCE,
            targetId: made.id,
            changes: { orderId: [null, billing.id] },
          });
        }
      }
    }
    // Search finds items by their orders' numbers and payment references (pack children too).
    reindexOrderItems(t, billing.id);
    return getOrder(t, ctx.collectionId, billing.id);
  });
}
