import { afterEach, describe, expect, it } from 'vitest';
import {
  addModification,
  addPayment,
  createItem,
  createOrder,
  createPack,
  createReference,
  getOrder,
  itemCost,
  recordSale,
  roundToTotal,
  spendingDetail,
  spendingReport,
  updatePayment,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

describe('spending report: foreign-currency orders add up (Codex adversarial review 2026-12-09, batch 6)', () => {
  it('converts each order once, so its lines never round away from its total', () => {
    const { db, ctx, collectionId } = setup();
    const a = createItem(db, ctx, { category: 'rolling_stock', status: 'owned' });
    const b = createItem(db, ctx, { category: 'rolling_stock', status: 'owned' });
    // Two CAD 0.01 lines at 0.5: one cent in all, where rounding each line gave none.
    createOrder(db, ctx, {
      orderedOn: '2026-06-01',
      currency: 'CAD',
      fxRateToBase: 0.5,
      status: 'complete',
      lines: [
        { kind: 'item', itemId: a.id, unitPriceMinor: 1 },
        { kind: 'item', itemId: b.id, unitPriceMinor: 1 },
      ],
    });
    // Three CAD 0.33 lines at 1.5: 99 × 1.5 = 148.5 → 148 (half to even); each line alone rounded to 50, 150 in all.
    const c = createItem(db, ctx, { category: 'rolling_stock', status: 'owned' });
    const d = createItem(db, ctx, { category: 'rolling_stock', status: 'owned' });
    const e = createItem(db, ctx, { category: 'rolling_stock', status: 'owned' });
    const foreign = createOrder(db, ctx, {
      orderedOn: '2027-06-01',
      currency: 'CAD',
      fxRateToBase: 1.5,
      status: 'complete',
      lines: [c, d, e].map((i) => ({ kind: 'item' as const, itemId: i.id, unitPriceMinor: 33 })),
    });
    // Each item's own cost agrees with the report to the cent: the order's lines are converted once.
    const e2 = [c, d, e].map((i) => itemCost(db, collectionId, i.id).totalMinor);
    expect(e2.reduce((a, b) => (a ?? 0) + (b ?? 0), 0)).toBe(148);
    // The order page's line costs are the same figures.
    const lineCosts = getOrder(db, collectionId, foreign.id).lines.map((l) => l.costBaseMinor);
    expect(lineCosts.reduce((a, b) => (a ?? 0) + (b ?? 0), 0)).toBe(148);
    const report = spendingReport(db, collectionId);
    expect(report.years.find((x) => x.year === 2026)).toMatchObject({ itemsMinor: 1 });
    expect(report.years.find((x) => x.year === 2027)).toMatchObject({ itemsMinor: 148 });
  });
});

describe('item costs on a foreign pack order', () => {
  it("a pack's children add up to the pack line's converted cost", () => {
    const { db, ctx, collectionId } = setup();
    const { pack, children } = createPack(db, ctx, {
      category: 'rolling_stock',
      name: 'Pair',
      status: 'owned',
      children: [
        { category: 'rolling_stock', name: 'A' },
        { category: 'rolling_stock', name: 'B' },
      ],
    });
    createOrder(db, ctx, {
      orderedOn: '2027-06-01',
      currency: 'CAD',
      fxRateToBase: 1.5,
      status: 'complete',
      lines: [{ kind: 'item', itemId: pack.id, unitPriceMinor: 66 }],
    });
    // 66 × 1.5 = 99 for the pack line; two children converting 33 each would give 50 + 50 = 100.
    const total = children.reduce((a, c) => a + (itemCost(db, collectionId, c.id).totalMinor ?? 0), 0);
    expect(total).toBe(spendingReport(db, collectionId).allTime.itemsMinor);
  });
});

describe('spending detail', () => {
  it('keeps how exactly each date is known', () => {
    const { db, ctx, collectionId } = setup();
    createItem(db, ctx, {
      category: 'rolling_stock',
      status: 'owned',
      pricePaid: { amountMinor: 100, currency: 'USD' },
      acquired: { on: '2025-01-01', precision: 'year' },
    });
    expect(spendingDetail(db, collectionId, 2025).rows).toMatchObject([{ date: '2025-01-01', datePrecision: 'year' }]);
  });
});

describe('roundToTotal', () => {
  it('keeps lines that nearly cancel out at their own size (Codex adversarial review 2026-12-09, batch 6)', () => {
    // +100,000 and -99,999 at 0.4: 40,000 and -39,999.6, which round to a total of 0.
    expect(roundToTotal(0, [40_000, -39_999.6])).toEqual([40_000, -40_000]);
    expect(roundToTotal(1, [0.5, 0.5])).toEqual([1, 0]);
    // Lines that cancel out exactly still add up to 0 (Antigravity review 2026-12-09).
    expect(roundToTotal(0, [1, -0.5, -0.5])).toEqual([1, 0, -1]);
    // Floors that add up to more than the total (floating-point error on huge amounts) come back
    // down: the result always adds up (Codex review of 580d90e).
    const down = roundToTotal(9, [5, 5]);
    expect(down.reduce((a, b) => a + b, 0)).toBe(9);
    // ...never from a line that cost nothing (Codex review of fe34451).
    expect(roundToTotal(9, [10, 0])).toEqual([9, 0]);
    expect(roundToTotal(148, [49.5, 49.5, 49.5])).toEqual([50, 49, 49]);
  });
});

describe('spending report', () => {
  it('adds up orders, item prices and paid work per year, without counting anything twice', () => {
    const { db, ctx, collectionId } = setup();
    const benchwork = createReference(db, ctx, 'expense_category', { name: 'Benchwork' });
    // Imported owned items keep their price on the item.
    createItem(db, ctx, {
      category: 'rolling_stock',
      status: 'owned',
      pricePaid: { amountMinor: 4500, currency: 'USD' },
      acquired: { on: '2025-03-01', precision: 'day' },
    });
    createItem(db, ctx, {
      category: 'rolling_stock',
      status: 'owned',
      pricePaid: { amountMinor: 1000, currency: 'USD' },
    });
    // Wishlist prices aren't spending.
    createItem(db, ctx, {
      category: 'rolling_stock',
      status: 'wishlist',
      pricePaid: { amountMinor: 9999, currency: 'USD' },
    });
    // An item on an order: the order line counts, not the item's own price.
    const loco = createItem(db, ctx, {
      category: 'locomotive',
      status: 'owned',
      pricePaid: { amountMinor: 50000, currency: 'USD' },
    });
    createOrder(db, ctx, {
      orderedOn: '2026-02-10',
      currency: 'USD',
      status: 'complete',
      shippingMinor: 1000,
      allocationMethod: 'by_price',
      lines: [
        { kind: 'item', itemId: loco.id, unitPriceMinor: 20000 },
        { kind: 'expense', expenseCategoryId: benchwork.id, description: 'Benchwork kit', unitPriceMinor: 80000 },
      ],
    });
    // Paid work on an item, and a sale.
    addModification(db, ctx, [loco.id], {
      kind: 'repaint',
      performed: { on: '2026-06-01', precision: 'day' },
      cost: { amountMinor: 7500, currency: 'USD' },
    });
    const sold = createItem(db, ctx, { category: 'rolling_stock', status: 'owned' });
    recordSale(db, ctx, { orderedOn: '2026-08-01', lines: [{ itemId: sold.id, priceMinor: 3000 }] });

    const r = spendingReport(db, collectionId);
    expect(r.baseCurrency).toBe('USD');
    expect(r.years.map((p) => p.year)).toEqual([2026, 2025, null]);
    const [y2026, y2025, noDate] = r.years;
    // Shipping split by price: 200 to the loco, 800 to the benchwork.
    expect(y2026).toMatchObject({
      itemsMinor: 20200,
      expensesMinor: 80800,
      workMinor: 7500,
      spentMinor: 108500,
      salesMinor: 3000,
      expenseCategories: [{ categoryId: benchwork.id, name: 'Benchwork', amountMinor: 80800 }],
    });
    expect(y2025).toMatchObject({ itemsMinor: 4500, spentMinor: 4500 });
    expect(noDate).toMatchObject({ itemsMinor: 1000, spentMinor: 1000 });
    expect(r.allTime).toMatchObject({ spentMinor: 114000, salesMinor: 3000 });
    expect(r.leftOut).toBe(0);

    // The list behind each row adds up to that row's Spent figure.
    const d2026 = spendingDetail(db, collectionId, 2026);
    expect(d2026.totalMinor).toBe(108500);
    expect(d2026.rows.map((x) => [x.origin, x.kind, x.amountMinor])).toEqual([
      ['order', 'expense', 80800],
      ['order', 'item', 20200],
      ['work', 'work', 7500],
    ]);
    expect(d2026.rows[0]).toMatchObject({ expenseCategory: 'Benchwork', description: 'Benchwork kit', itemId: null });
    expect(d2026.rows[1]).toMatchObject({ itemId: loco.id });
    // Items with a price and no date bought are the "date not known" list.
    const none = spendingDetail(db, collectionId, null);
    expect(none.totalMinor).toBe(1000);
    expect(none.rows).toMatchObject([{ origin: 'item', date: null, amountMinor: 1000 }]);
    const every = spendingDetail(db, collectionId, 'all');
    expect(every.rows.find((x) => x.origin === 'order')?.datePrecision).toBe('day');
    expect(every.all).toBe(true);
    expect(every.totalMinor).toBe(114000);
  });

  it('counts open orders in full with what they still owe, and skips cancelled orders', () => {
    const { db, ctx, collectionId } = setup();
    const a = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    const open = createOrder(db, ctx, {
      orderedOn: '2026-11-20',
      currency: 'USD',
      status: 'open',
      subtotalMinor: 20999,
      totalMinor: 20999,
      lines: [{ kind: 'item', itemId: a.id, unitPriceMinor: 20999 }],
    });
    addPayment(db, ctx, open.id, { kind: 'deposit', paidOn: '2026-11-20', amountMinor: 5000, currency: 'USD' });
    const b = createItem(db, ctx, { category: 'rolling_stock', status: 'owned' });
    createOrder(db, ctx, {
      orderedOn: '2026-05-01',
      currency: 'USD',
      status: 'complete',
      subtotalMinor: 4000,
      totalMinor: 4000,
      lines: [{ kind: 'item', itemId: b.id, unitPriceMinor: 4000 }],
    });
    createOrder(db, ctx, { orderedOn: '2026-04-01', currency: 'USD', status: 'cancelled', totalMinor: 99900 });

    const [y] = spendingReport(db, collectionId).years;
    expect(y).toMatchObject({ year: 2026, itemsMinor: 24999, spentMinor: 24999, stillOwedMinor: 15999 });
  });

  it('converts other currencies with the order rate, and counts what it cannot convert', () => {
    const { db, ctx, collectionId } = setup();
    createOrder(db, ctx, {
      orderedOn: '2026-01-05',
      currency: 'JPY',
      status: 'complete',
      totalMinor: 10000,
      totalBaseMinor: 6700,
    });
    createItem(db, ctx, {
      category: 'rolling_stock',
      status: 'owned',
      pricePaid: { amountMinor: 3000, currency: 'GBP' },
      acquired: { on: '2026-01-05', precision: 'day' },
    });
    const r = spendingReport(db, collectionId);
    expect(r.years[0]).toMatchObject({ year: 2026, otherMinor: 6700, spentMinor: 6700 });
    expect(r.leftOut).toBe(1);
  });

  it('takes refunds that lowered the cost off what was spent', () => {
    const { db, ctx, collectionId } = setup();
    const a = createItem(db, ctx, { category: 'rolling_stock', status: 'owned' });
    const o = createOrder(db, ctx, {
      orderedOn: '2026-05-01',
      currency: 'USD',
      status: 'complete',
      subtotalMinor: 4000,
      totalMinor: 4000,
      lines: [{ kind: 'item', itemId: a.id, unitPriceMinor: 4000 }],
    });
    addPayment(db, ctx, o.id, { kind: 'payment', paidOn: '2026-05-01', amountMinor: 4000 });
    addPayment(db, ctx, o.id, { kind: 'refund', paidOn: '2026-05-09', amountMinor: 1500 });
    expect(spendingReport(db, collectionId).years[0]).toMatchObject({ itemsMinor: 2500, spentMinor: 2500 });
  });

  it('is empty for a new collection', () => {
    const { db, collectionId } = setup();
    expect(spendingReport(db, collectionId)).toMatchObject({ years: [], leftOut: 0, allTime: { spentMinor: 0 } });
  });
});

describe('payments left out of Spending (a gift card someone gave you, §13 2026-12-21)', () => {
  const twoLineOrder = () => {
    const t = setup();
    const a = createItem(t.db, t.ctx, { category: 'rolling_stock', status: 'owned' });
    const b = createItem(t.db, t.ctx, { category: 'rolling_stock', status: 'owned' });
    const o = createOrder(t.db, t.ctx, {
      orderedOn: '2026-05-01',
      currency: 'USD',
      status: 'complete',
      subtotalMinor: 10000,
      totalMinor: 10000,
      lines: [
        { kind: 'item', itemId: a.id, unitPriceMinor: 6000 },
        { kind: 'item', itemId: b.id, unitPriceMinor: 4000 },
      ],
    });
    return { ...t, a, b, o };
  };

  it('leaves the gift card out of Spending, while items keep their cost and the order its balance', () => {
    const { db, ctx, collectionId, o, a, b } = twoLineOrder();
    const card = addPayment(db, ctx, o.id, {
      kind: 'payment',
      paidOn: '2026-05-01',
      amountMinor: 3000,
      method: 'Gift card',
      leftOutOfSpending: true,
    });
    addPayment(db, ctx, o.id, { kind: 'payment', paidOn: '2026-05-01', amountMinor: 7000 });
    expect(card.payments.find((p) => p.method === 'Gift card')?.leftOutOfSpending).toBe(true);
    // Spent: the $70 paid out of pocket, split over the lines by cost (4200 + 2800).
    expect(spendingReport(db, collectionId).years[0]).toMatchObject({ itemsMinor: 7000, spentMinor: 7000 });
    expect(spendingDetail(db, collectionId, 'all').totalMinor).toBe(7000);
    // Items keep their real price and the order owes nothing.
    expect(itemCost(db, collectionId, a.id).totalMinor).toBe(6000);
    expect(itemCost(db, collectionId, b.id).totalMinor).toBe(4000);
    expect(getOrder(db, collectionId, o.id).balanceDueMinor).toBe(0);
  });

  it('takes a payment for one item off that item first, and never below zero', () => {
    const { db, ctx, collectionId, o } = twoLineOrder();
    const lineB = o.lines[1]?.id;
    addPayment(db, ctx, o.id, {
      kind: 'payment',
      paidOn: '2026-05-01',
      amountMinor: 5000,
      orderLineId: lineB,
      leftOutOfSpending: true,
    });
    // $40 comes off the second item, the other $10 off the order's other line.
    const rows = spendingDetail(db, collectionId, 'all').rows;
    expect(rows.map((r) => r.amountMinor).sort((x, y) => x - y)).toEqual([0, 5000]);
    expect(spendingReport(db, collectionId).allTime.spentMinor).toBe(5000);
    // More than the order cost leaves none of it, not a negative figure.
    addPayment(db, ctx, o.id, { kind: 'payment', paidOn: '2026-05-02', amountMinor: 9000, leftOutOfSpending: true });
    expect(spendingReport(db, collectionId).allTime.spentMinor).toBe(0);
  });

  it('leaves the whole order out when a left-out payment cannot be converted', () => {
    const { db, ctx, collectionId, o } = twoLineOrder();
    addPayment(db, ctx, o.id, {
      kind: 'payment',
      paidOn: '2026-05-01',
      amountMinor: 1000,
      currency: 'GBP',
      leftOutOfSpending: true,
    });
    const r = spendingReport(db, collectionId);
    expect(r.leftOut).toBe(1);
    expect(r.years).toHaveLength(0);
  });

  it('follows a change of the tick, and refuses it on a refund', () => {
    const { db, ctx, collectionId, o } = twoLineOrder();
    const withCard = addPayment(db, ctx, o.id, { kind: 'payment', paidOn: '2026-05-01', amountMinor: 10000 });
    const id = withCard.payments[0]?.id ?? '';
    expect(spendingReport(db, collectionId).allTime.spentMinor).toBe(10000);
    updatePayment(db, ctx, o.id, id, { leftOutOfSpending: true });
    expect(spendingReport(db, collectionId).allTime.spentMinor).toBe(0);
    updatePayment(db, ctx, o.id, id, { leftOutOfSpending: false });
    expect(spendingReport(db, collectionId).allTime.spentMinor).toBe(10000);
    expect(() =>
      addPayment(db, ctx, o.id, { kind: 'refund', paidOn: '2026-05-09', amountMinor: 100, leftOutOfSpending: true }),
    ).toThrow();
  });

  it('is used in the order currency conversion too', () => {
    const { db, ctx, collectionId } = setup();
    const a = createItem(db, ctx, { category: 'rolling_stock', status: 'owned' });
    const o = createOrder(db, ctx, {
      orderedOn: '2026-06-01',
      currency: 'CAD',
      fxRateToBase: 0.5,
      status: 'complete',
      subtotalMinor: 10000,
      totalMinor: 10000,
      lines: [{ kind: 'item', itemId: a.id, unitPriceMinor: 10000 }],
    });
    addPayment(db, ctx, o.id, { kind: 'payment', paidOn: '2026-06-01', amountMinor: 4000, leftOutOfSpending: true });
    // CAD 100 at 0.5 = 50; CAD 40 of it was a gift = 20 off.
    expect(spendingReport(db, collectionId).allTime.spentMinor).toBe(3000);
  });
});
