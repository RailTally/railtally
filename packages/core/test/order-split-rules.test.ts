import { auditLog, orderLines, orders } from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyOrderSplitRules,
  createItem,
  createOrder,
  getInstallSetting,
  getOrder,
  ORDER_SPLIT_RULES,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

describe('applyOrderSplitRules (data-model §13 2026-12-18)', () => {
  it('re-splits stored shares once: tax by price, shipping as the order says', () => {
    const { db, ctx } = setup();
    const a = createItem(db, ctx, { category: 'rolling_stock' });
    const b = createItem(db, ctx, { category: 'rolling_stock' });
    const order = createOrder(db, ctx, {
      orderedOn: '2026-11-20',
      currency: 'USD',
      allocationMethod: 'even',
      subtotalMinor: 4000,
      shippingMinor: 1000,
      taxMinor: 400,
      totalMinor: 5400,
      lines: [
        { kind: 'item', itemId: a.id, unitPriceMinor: 3000 },
        { kind: 'item', itemId: b.id, unitPriceMinor: 1000 },
      ],
    });
    // What the old rules stored for an "even" order: tax split evenly too.
    for (const l of order.lines) {
      db.update(orderLines).set({ allocTaxMinor: 200 }).where(eq(orderLines.id, l.id)).run();
    }

    expect(applyOrderSplitRules(db)).toBe(1);
    const after = getOrder(db, ctx.collectionId, order.id);
    expect(after.lines.map((l) => [l.allocShippingMinor, l.allocTaxMinor])).toEqual([
      [500, 300],
      [500, 100],
    ]);
    expect(getInstallSetting(db, 'orders.split_rules')).toBe(ORDER_SPLIT_RULES);
    const audit = db.select().from(auditLog).where(eq(auditLog.targetId, order.id)).all();
    expect(audit.at(-1)).toMatchObject({
      actorKind: 'system',
      action: 'update',
      targetType: 'orders',
      changes: { splitRules: [1, ORDER_SPLIT_RULES] },
    });
    // The order itself is untouched: no new version, so an open edit form still saves.
    expect(db.select({ v: orders.version }).from(orders).where(eq(orders.id, order.id)).get()?.v).toBe(order.version);

    // Runs once: a later start leaves everything alone.
    db.update(orderLines).set({ allocTaxMinor: 200 }).where(eq(orderLines.orderId, order.id)).run();
    expect(applyOrderSplitRules(db)).toBeNull();
    expect(getOrder(db, ctx.collectionId, order.id).lines.map((l) => l.allocTaxMinor)).toEqual([200, 200]);
  });

  it('counts no order when every split already follows the rules', () => {
    const { db, ctx } = setup();
    const a = createItem(db, ctx, { category: 'rolling_stock' });
    createOrder(db, ctx, {
      orderedOn: '2026-11-20',
      currency: 'USD',
      shippingMinor: 500,
      taxMinor: 80,
      lines: [{ kind: 'item', itemId: a.id, unitPriceMinor: 1000 }],
    });
    expect(applyOrderSplitRules(db)).toBe(0);
    expect(getInstallSetting(db, 'orders.split_rules')).toBe(ORDER_SPLIT_RULES);
  });
});
