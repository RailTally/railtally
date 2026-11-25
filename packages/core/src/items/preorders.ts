// Preorders (roadmap 2.3–2.4).
//
//  - A slip is an expected-date change to a later date. Moving a date earlier, or setting
//    the first date, is not a slip. The history lives in item_events (kind = eta).
//  - Receiving ("Mark arrived") moves preordered items to owned in one go: acquired date =
//    the arrival date, optional storage location, and each purchase order they are on
//    becomes complete (everything on it arrived) or partially received. When asked, a
//    completed order's remaining balance is recorded as a "balance" payment. (Without it,
//    a completed order with no payments at all counts as settled; see orders balanceDue.)

import type { Db } from '@railtally/db';
import { itemEvents, items, orderLines, orders } from '@railtally/db/schema';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { type Context, checkReferenceLinks, id } from '../common.ts';
import { CoreError } from '../errors.ts';
import { addPayment, getOrder, updateOrder } from '../orders/service.ts';
import { isoDate, parseInput } from '../validation.ts';
import { changeItemStatus, updateItem } from './service.ts';

/** True when an expected date moved later. */
export function isSlip(fromOn: string | null, toOn: string | null): boolean {
  return fromOn !== null && toOn !== null && toOn > fromOn;
}

/** How many times each item's expected date was pushed back. */
export function slipCounts(db: Db, collectionId: string, itemIds: string[]): Map<string, number> {
  const out = new Map<string, number>();
  if (itemIds.length === 0) return out;
  const rows = db
    .select({ itemId: itemEvents.itemId, from: itemEvents.fromEtaOn, to: itemEvents.toEtaOn })
    .from(itemEvents)
    .where(
      and(eq(itemEvents.collectionId, collectionId), eq(itemEvents.kind, 'eta'), inArray(itemEvents.itemId, itemIds)),
    )
    .all();
  for (const r of rows) if (isSlip(r.from, r.to)) out.set(r.itemId, (out.get(r.itemId) ?? 0) + 1);
  return out;
}

const ReceiveInput = z.strictObject({
  itemIds: z.array(id).min(1).max(500),
  receivedOn: isoDate,
  locationId: id.nullable().optional(),
  /** Record the remaining balance as paid on orders that this completes. */
  payBalance: z.boolean().optional(),
});

export interface ReceiveResult {
  itemIds: string[];
  orders: { orderId: string; status: string; balancePaidMinor: number }[];
}

export function receiveItems(db: Db, ctx: Context, input: unknown): ReceiveResult {
  const data = parseInput(ReceiveInput, input);
  const itemIds = [...new Set(data.itemIds)];
  if (data.locationId) checkReferenceLinks(db, ctx.collectionId, { locationId: 'location' }, data);
  const rows = db
    .select({ id: items.id, status: items.status, deletedAt: items.deletedAt, version: items.version })
    .from(items)
    .where(and(eq(items.collectionId, ctx.collectionId), inArray(items.id, itemIds)))
    .all();
  for (const itemId of itemIds) {
    const row = rows.find((r) => r.id === itemId);
    if (!row || row.deletedAt !== null)
      throw new CoreError('not_found', 'No such item in this collection.', { itemId });
    if (row.status !== 'preordered') {
      throw new CoreError('validation_failed', 'Only preordered items can be marked as arrived.', {
        fields: { itemIds: [`${itemId} is ${row.status}`] },
        itemId,
      });
    }
  }

  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    for (const itemId of itemIds) {
      const moved = changeItemStatus(t, ctx, itemId, {
        to: 'owned',
        version: rows.find((r) => r.id === itemId)?.version,
        effectiveOn: data.receivedOn,
        cascade: true,
      });
      updateItem(t, ctx, itemId, {
        version: moved.version,
        acquired: { on: data.receivedOn, precision: 'day' },
        ...(data.locationId !== undefined ? { locationId: data.locationId } : {}),
      });
    }

    // Orders these items are on: complete when nothing on them is still preordered.
    const orderIds = [
      ...new Set(
        t
          .select({ orderId: orderLines.orderId })
          .from(orderLines)
          .innerJoin(orders, eq(orders.id, orderLines.orderId))
          .where(
            and(
              eq(orderLines.collectionId, ctx.collectionId),
              inArray(orderLines.itemId, itemIds),
              eq(orders.direction, 'purchase'),
              isNull(orders.deletedAt),
            ),
          )
          .all()
          .map((r) => r.orderId),
      ),
    ];
    const result: ReceiveResult['orders'] = [];
    for (const orderId of orderIds) {
      const order = getOrder(t, ctx.collectionId, orderId);
      if (order.status === 'cancelled' || order.status === 'complete') continue;
      const lineItemIds = order.lines.map((l) => l.itemId).filter((x): x is string => !!x);
      const waiting = t
        .select({ id: items.id })
        .from(items)
        .where(and(inArray(items.id, lineItemIds), eq(items.status, 'preordered'), isNull(items.deletedAt)))
        .all().length;
      const status = waiting === 0 ? 'complete' : 'partially_received';
      const balance = order.balanceDueMinor;
      if (order.status !== status) updateOrder(t, ctx, orderId, { version: order.version, status });
      let paid = 0;
      if (status === 'complete' && data.payBalance && balance > 0) {
        addPayment(t, ctx, orderId, { kind: 'balance', paidOn: data.receivedOn, amountMinor: balance });
        paid = balance;
      }
      result.push({ orderId, status, balancePaidMinor: paid });
    }
    return { itemIds, orders: result };
  });
}
