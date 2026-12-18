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
  updateOrder,
  updatePayment,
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
      // It was paid off when billed: the rest is recorded as the balance, so nothing is owed.
      ['balance', 30994 - 2700, '632690', '2026-11-20', null],
    ]);
    expect(res.balanceDueMinor).toBe(0);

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
    expect(res.payments.map((p) => [p.kind, p.amountMinor, p.paidOn])).toEqual([
      ['deposit', 2700, '2025-03-03'],
      ['balance', 24295 + 2999 + 1000, '2026-11-20'],
    ]);
    expect(res.balanceDueMinor).toBe(0);
  });

  it('works the made-up balance out again for a second item on the same paid-off order', () => {
    const { db, ctx, loco, caboose, billing } = bought();
    addPreorderHistory(db, ctx, loco.id, {
      preorder: { kind: 'new', orderNumber: '558184', orderedOn: '2025-03-02' },
      deposit: { amountMinor: 2700 },
    });
    const res = addPreorderHistory(db, ctx, caboose.id, {
      preorder: { kind: 'new', orderNumber: '558190', orderedOn: '2025-03-05' },
      deposit: { amountMinor: 500 },
    });
    expect(res.id).toBe(billing.id);
    expect(res.payments.map((p) => [p.kind, p.amountMinor])).toEqual([
      ['deposit', 2700],
      ['deposit', 500],
      ['balance', 30994 - 2700 - 500],
    ]);
    expect(res.balanceDueMinor).toBe(0);
  });

  it('keeps what the person put on the made-up balance when it is worked out again', () => {
    const { db, ctx, loco, caboose, billing } = bought();
    const first = addPreorderHistory(db, ctx, loco.id, {
      preorder: { kind: 'new', orderNumber: '558184', orderedOn: '2025-03-02' },
      deposit: { amountMinor: 2700 },
    });
    const made = first.payments.find((p) => p.kind === 'balance');
    updatePayment(db, ctx, billing.id, made?.id ?? '', { note: 'Card ending 1234', method: 'card' });
    const res = addPreorderHistory(db, ctx, caboose.id, {
      preorder: { kind: 'new', orderNumber: '558190', orderedOn: '2025-03-05' },
      deposit: { amountMinor: 500 },
    });
    const balance = res.payments.find((p) => p.kind === 'balance');
    expect(balance).toMatchObject({
      id: made?.id,
      amountMinor: 30994 - 2700 - 500,
      note: 'Card ending 1234',
      method: 'card',
    });
    expect(res.balanceDueMinor).toBe(0);
  });

  it('leaves a made-up balance alone once the person changed its amount (Antigravity review of 24178a5)', () => {
    const { db, ctx, loco, caboose, billing } = bought();
    const first = addPreorderHistory(db, ctx, loco.id, {
      preorder: { kind: 'new', orderNumber: '558184', orderedOn: '2025-03-02' },
      deposit: { amountMinor: 2700 },
    });
    const made = first.payments.find((p) => p.kind === 'balance');
    // What they actually paid, as the shop's receipt says (the order stays paid off).
    updatePayment(db, ctx, billing.id, made?.id ?? '', { amountMinor: 28394 });
    const res = addPreorderHistory(db, ctx, caboose.id, {
      preorder: { kind: 'new', orderNumber: '558190', orderedOn: '2025-03-05' },
      deposit: { amountMinor: 500 },
    });
    expect(res.payments.find((p) => p.id === made?.id)?.amountMinor).toBe(28394);
  });

  it('works the made-up balance out again right when the order has a refund', () => {
    const { db, ctx, loco, caboose, billing } = bought();
    addPreorderHistory(db, ctx, loco.id, {
      preorder: { kind: 'new', orderNumber: '558184', orderedOn: '2025-03-02' },
      deposit: { amountMinor: 2700 },
    });
    // A cost refund (something credited back): it lowers the cost, not what was owed, and
    // mustn't be taken for an overpayment given back when the balance is worked out again.
    addPayment(db, ctx, billing.id, { kind: 'refund', paidOn: '2026-11-25', amountMinor: 500 });
    const res = addPreorderHistory(db, ctx, caboose.id, {
      preorder: { kind: 'new', orderNumber: '558190', orderedOn: '2025-03-05' },
      deposit: { amountMinor: 1000 },
    });
    expect(res.payments.find((p) => p.kind === 'balance')?.amountMinor).toBe(30994 - 2700 - 1000);
    expect(res.balanceDueMinor).toBe(0);
  });

  it('never changes a balance the person entered', () => {
    const { db, ctx, loco, billing } = bought();
    addPayment(db, ctx, billing.id, { kind: 'balance', paidOn: '2026-11-20', amountMinor: 30994 });
    const res = addPreorderHistory(db, ctx, loco.id, {
      preorder: { kind: 'new', orderNumber: '558184', orderedOn: '2025-03-02' },
      deposit: { amountMinor: 2700 },
    });
    expect(res.payments.map((p) => [p.kind, p.amountMinor])).toEqual([
      ['deposit', 2700],
      ['balance', 30994],
    ]);
  });

  it('leaves an order that was still owed alone apart from the deposit', () => {
    const { db, ctx, loco, billing } = bought();
    updateOrder(db, ctx, billing.id, { version: billing.version, status: 'open' });
    const res = addPreorderHistory(db, ctx, loco.id, {
      preorder: { kind: 'new', orderNumber: '558184', orderedOn: '2025-03-02' },
      deposit: { amountMinor: 2700 },
    });
    expect(res.payments.map((p) => p.kind)).toEqual(['deposit']);
    expect(res.balanceDueMinor).toBe(30994 - 2700);
  });

  it('works without a deposit, and with the shop of the billing order by default', () => {
    const { db, ctx, loco, billing } = bought();
    const res = addPreorderHistory(db, ctx, loco.id, { preorder: { kind: 'new', orderedOn: '2025-03-02' } });
    expect(res.payments).toEqual([]);
    const pre = getOrder(db, ctx.collectionId, res.lines.find((l) => l.itemId === loco.id)?.fromOrder?.id ?? '');
    expect(pre.retailerId).toBe(billing.retailerId);
    expect(pre.orderNumber).toBeNull();
  });

  /** A deposit entered as an order of its own, with no item on it. */
  function depositOrder(db: Parameters<typeof createOrder>[0], ctx: Parameters<typeof createOrder>[1]) {
    const pre = createOrder(db, ctx, {
      orderedOn: '2025-03-02',
      currency: 'USD',
      status: 'open',
      orderNumber: '558184',
      totalMinor: 2700,
      lines: [],
    });
    return addPayment(db, ctx, pre.id, { kind: 'deposit', paidOn: '2025-03-02', amountMinor: 2700 });
  }

  it('links to a preorder order already entered and takes its lone deposit along', () => {
    const { db, ctx, loco, billing } = bought();
    const pre = depositOrder(db, ctx);
    const res = addPreorderHistory(db, ctx, loco.id, { preorder: { kind: 'existing', orderId: pre.id } });
    const line = res.lines.find((l) => l.itemId === loco.id);
    expect(res.payments.map((p) => [p.kind, p.amountMinor, p.reference, p.orderLineId])).toEqual([
      ['deposit', 2700, '558184', line?.id],
      ['balance', 30994 - 2700, '632690', null],
    ]);
    const after = getOrder(db, ctx.collectionId, pre.id);
    // Left as billing leaves an order with nothing on it, so spending counts the money once.
    expect(after).toMatchObject({ status: 'complete', totalMinor: 0, subtotalMinor: 0, balanceDueMinor: 0 });
    expect(after.payments).toEqual([]);
    expect(getItemPurchase(db, ctx.collectionId, loco.id)?.preorderedOn?.orderId).toBe(pre.id);
    expect(billing.id).toBe(res.id);
  });

  it('adds a deposit that moved across to a balance-only price, once', () => {
    const { db, ctx, loco } = bought(24295);
    const pre = depositOrder(db, ctx);
    const res = addPreorderHistory(db, ctx, loco.id, {
      preorder: { kind: 'existing', orderId: pre.id },
      addDepositToPrice: true,
    });
    expect(res.lines.find((l) => l.itemId === loco.id)?.lineTotalMinor).toBe(26995);
    expect(res.payments.filter((p) => p.kind === 'deposit').map((p) => p.amountMinor)).toEqual([2700]);
    expect(res.balanceDueMinor).toBe(0);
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

  it('refuses unclear payments on an order with no items, a deposit given twice, and nothing to add', () => {
    const { db, ctx, loco } = bought();
    const existing = (orderId: string) => ({ preorder: { kind: 'existing', orderId } });
    const two = createOrder(db, ctx, { orderedOn: '2025-03-02', currency: 'USD', status: 'open', lines: [] });
    addPayment(db, ctx, two.id, { kind: 'deposit', paidOn: '2025-03-02', amountMinor: 2700 });
    addPayment(db, ctx, two.id, { kind: 'deposit', paidOn: '2025-03-09', amountMinor: 500 });
    expect(errorOf(() => addPreorderHistory(db, ctx, loco.id, existing(two.id)))).toBe(
      'orders.preorderHistoryUnclearPayments',
    );
    const paid = createOrder(db, ctx, { orderedOn: '2025-03-02', currency: 'USD', status: 'open', lines: [] });
    addPayment(db, ctx, paid.id, { kind: 'payment', paidOn: '2025-03-02', amountMinor: 900 });
    expect(errorOf(() => addPreorderHistory(db, ctx, loco.id, existing(paid.id)))).toBe(
      'orders.preorderHistoryUnclearPayments',
    );
    const one = createOrder(db, ctx, { orderedOn: '2025-03-02', currency: 'USD', status: 'open', lines: [] });
    addPayment(db, ctx, one.id, { kind: 'deposit', paidOn: '2025-03-02', amountMinor: 2700 });
    expect(
      errorOf(() => addPreorderHistory(db, ctx, loco.id, { ...existing(one.id), deposit: { amountMinor: 2700 } })),
    ).toBe('orders.preorderHistoryDepositTwice');
    const empty = createOrder(db, ctx, { orderedOn: '2025-03-02', currency: 'USD', status: 'open', lines: [] });
    expect(
      errorOf(() => addPreorderHistory(db, ctx, loco.id, { ...existing(empty.id), addDepositToPrice: true })),
    ).toBe('orders.preorderHistoryNoDeposit');
    expect(getItemPurchase(db, ctx.collectionId, loco.id)?.preorderedOn).toBeNull();
  });

  it('refuses counted track', () => {
    const { db, ctx } = bought();
    const lot = createItem(db, ctx, { category: 'track', trackingMode: 'lot' });
    createOrder(db, ctx, {
      orderedOn: '2026-11-20',
      currency: 'USD',
      status: 'complete',
      totalMinor: 1000,
      lines: [{ kind: 'item', itemId: lot.id, unitPriceMinor: 1000 }],
    });
    expect(
      errorOf(() => addPreorderHistory(db, ctx, lot.id, { preorder: { kind: 'new', orderedOn: '2025-03-02' } })),
    ).toBe('orders.preorderHistoryLot');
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
