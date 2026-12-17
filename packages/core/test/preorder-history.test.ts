import { afterEach, describe, expect, it } from 'vitest';
import {
  addPayment,
  addPreorderHistory,
  CoreError,
  createItem,
  createOrder,
  getItemPurchase,
  getOrder,
  itemCost,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function errorOf(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof CoreError ? (e.messageKey ?? e.code) : `not a CoreError: ${String(e)}`;
  }
}

/** A locomotive entered as bought on the order that billed its balance (no preorder recorded). */
function bought(price = 26995) {
  const s = setup();
  const loco = createItem(s.db, s.ctx, { category: 'locomotive', status: 'owned' });
  const caboose = createItem(s.db, s.ctx, { category: 'rolling_stock', status: 'owned' });
  const billing = createOrder(s.db, s.ctx, {
    orderedOn: '2026-11-20',
    currency: 'USD',
    status: 'complete',
    orderNumber: '632690',
    subtotalMinor: price + 2999,
    shippingMinor: 1000,
    totalMinor: price + 2999 + 1000,
    lines: [
      { kind: 'item', itemId: loco.id, unitPriceMinor: price },
      { kind: 'item', itemId: caboose.id, unitPriceMinor: 2999 },
    ],
  });
  return { ...s, loco, caboose, billing };
}

describe('adding a preorder to an item already bought', () => {
  it('makes a finished preorder order, links the line and records the deposit', () => {
    const { db, ctx, loco, billing } = bought();
    const costBefore = itemCost(db, ctx.collectionId, loco.id).totalMinor;
    const res = addPreorderHistory(db, ctx, loco.id, {
      preorder: { kind: 'new', orderNumber: '558184', orderedOn: '2025-03-02' },
      deposit: { amountMinor: 2700 },
    });
    expect(res.id).toBe(billing.id);
    const line = res.lines.find((l) => l.itemId === loco.id);
    expect(line?.lineTotalMinor).toBe(26995);
    expect(line?.fromOrder).toMatchObject({ orderNumber: '558184' });
    expect(res.payments.map((p) => [p.kind, p.amountMinor, p.reference, p.paidOn, p.orderLineId])).toEqual([
      ['deposit', 2700, '558184', '2025-03-02', line?.id],
    ]);

    const pre = getOrder(db, ctx.collectionId, line?.fromOrder?.id ?? '');
    expect(pre).toMatchObject({ status: 'complete', totalMinor: 0, orderedOn: '2025-03-02', balanceDueMinor: 0 });
    expect(pre.lines).toEqual([]);
    expect(pre.billedElsewhere).toEqual([expect.objectContaining({ itemId: loco.id, orderId: billing.id })]);

    expect(getItemPurchase(db, ctx.collectionId, loco.id)?.preorderedOn).toEqual({
      orderId: pre.id,
      orderNumber: '558184',
    });
    // The deposit is money paid, not cost: the item costs what it did.
    expect(itemCost(db, ctx.collectionId, loco.id).totalMinor).toBe(costBefore);
  });

  it('raises a balance-only price by the deposit, and the order total follows', () => {
    const { db, ctx, loco } = bought(24295);
    const res = addPreorderHistory(db, ctx, loco.id, {
      preorder: { kind: 'new', orderNumber: '558184', orderedOn: '2025-03-02' },
      deposit: { amountMinor: 2700, paidOn: '2025-03-03' },
      addDepositToPrice: true,
    });
    expect(res.lines.find((l) => l.itemId === loco.id)?.lineTotalMinor).toBe(26995);
    expect(res).toMatchObject({ subtotalMinor: 26995 + 2999, totalMinor: 26995 + 2999 + 1000 });
    expect(res.warnings).toEqual([]);
    expect(res.payments[0]?.paidOn).toBe('2025-03-03');
  });

  it('works without a deposit, and with the shop of the billing order by default', () => {
    const { db, ctx, loco, billing } = bought();
    const res = addPreorderHistory(db, ctx, loco.id, { preorder: { kind: 'new', orderedOn: '2025-03-02' } });
    expect(res.payments).toEqual([]);
    const pre = getOrder(db, ctx.collectionId, res.lines.find((l) => l.itemId === loco.id)?.fromOrder?.id ?? '');
    expect(pre.retailerId).toBe(billing.retailerId);
    expect(pre.orderNumber).toBeNull();
  });

  it('links to a preorder order already entered and takes its lone deposit along', () => {
    const { db, ctx, loco, billing } = bought();
    const pre = createOrder(db, ctx, {
      orderedOn: '2025-03-02',
      currency: 'USD',
      status: 'open',
      orderNumber: '558184',
      totalMinor: 2700,
      lines: [],
    });
    addPayment(db, ctx, pre.id, { kind: 'deposit', paidOn: '2025-03-02', amountMinor: 2700 });
    const res = addPreorderHistory(db, ctx, loco.id, { preorder: { kind: 'existing', orderId: pre.id } });
    expect(res.payments.map((p) => [p.kind, p.amountMinor, p.reference])).toEqual([['deposit', 2700, '558184']]);
    const after = getOrder(db, ctx.collectionId, pre.id);
    expect(after.status).toBe('complete');
    expect(after.payments).toEqual([]);
    expect(getItemPurchase(db, ctx.collectionId, loco.id)?.preorderedOn?.orderId).toBe(pre.id);
    expect(billing.id).toBe(res.id);
  });

  it('leaves an existing preorder order partly received while it still has preorders waiting', () => {
    const { db, ctx, loco } = bought();
    const waiting = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    const pre = createOrder(db, ctx, {
      orderedOn: '2025-03-02',
      currency: 'USD',
      status: 'open',
      orderNumber: '558184',
      subtotalMinor: 30000,
      totalMinor: 30000,
      lines: [{ kind: 'item', itemId: waiting.id, unitPriceMinor: 30000 }],
    });
    addPayment(db, ctx, pre.id, { kind: 'deposit', paidOn: '2025-03-02', amountMinor: 500 });
    addPreorderHistory(db, ctx, loco.id, { preorder: { kind: 'existing', orderId: pre.id } });
    const after = getOrder(db, ctx.collectionId, pre.id);
    expect(after.status).toBe('partially_received');
    expect(after.payments).toHaveLength(1); // its own whole-order deposit stays with what's left
  });
});

describe('what adding a preorder refuses', () => {
  it('refuses items not bought, items on no order, and doing it twice', () => {
    const { db, ctx, loco, billing } = bought();
    const pre = { preorder: { kind: 'new', orderedOn: '2025-03-02' } };
    const waiting = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    expect(errorOf(() => addPreorderHistory(db, ctx, waiting.id, pre))).toBe('orders.preorderHistoryStatus');
    const loose = createItem(db, ctx, { category: 'locomotive', status: 'owned' });
    expect(errorOf(() => addPreorderHistory(db, ctx, loose.id, pre))).toBe('orders.preorderHistoryNoOrder');
    addPreorderHistory(db, ctx, loco.id, pre);
    expect(errorOf(() => addPreorderHistory(db, ctx, loco.id, pre))).toBe('orders.preorderHistoryAlready');
    expect(getOrder(db, ctx.collectionId, billing.id).payments).toEqual([]);
  });

  it('refuses the same order, another currency, and cancelled or sale orders', () => {
    const { db, ctx, loco, billing } = bought();
    const existing = (orderId: string) => ({ preorder: { kind: 'existing', orderId } });
    expect(errorOf(() => addPreorderHistory(db, ctx, loco.id, existing(billing.id)))).toBe(
      'orders.preorderHistorySameOrder',
    );
    const cad = createOrder(db, ctx, { orderedOn: '2025-03-02', currency: 'CAD', status: 'open', lines: [] });
    expect(errorOf(() => addPreorderHistory(db, ctx, loco.id, existing(cad.id)))).toBe(
      'orders.preorderHistoryCurrency',
    );
    const cancelled = createOrder(db, ctx, {
      orderedOn: '2025-03-02',
      currency: 'USD',
      status: 'cancelled',
      lines: [],
    });
    expect(errorOf(() => addPreorderHistory(db, ctx, loco.id, existing(cancelled.id)))).toBe(
      'orders.preorderHistoryOrderNotUsable',
    );
    // Nothing changed on the way.
    expect(getItemPurchase(db, ctx.collectionId, loco.id)?.preorderedOn).toBeNull();
  });
});
