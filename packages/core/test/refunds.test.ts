import { afterEach, describe, expect, it } from 'vitest';
import { addPayment, createItem, createOrder, getOrder, itemCost, lineRefunds, orderRefunds } from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const order = (totalMinor: number, status = 'open') => ({ status, totalMinor, currency: 'USD' });
const pay = (kind: string, amountMinor: number, orderLineId: string | null = null) => ({
  kind,
  amountMinor,
  currency: 'USD',
  orderLineId,
});

describe('refunds', () => {
  it('give back an overpayment first, then lower the cost', () => {
    // Paid twice by mistake, shop sends the extra back: cost unchanged, nothing owed.
    expect(
      orderRefunds(order(10000), [pay('payment', 10000), pay('payment', 2000), pay('refund', 2000)]),
    ).toMatchObject({ overpaidRefundMinor: 2000, costRefundMinor: 0, netTotalMinor: 10000, balanceMinor: 0 });
    // Paid in full, partial refund for a damaged car: the order cost less.
    expect(orderRefunds(order(10000), [pay('payment', 10000), pay('refund', 1500)])).toMatchObject({
      overpaidRefundMinor: 0,
      costRefundMinor: 1500,
      netTotalMinor: 8500,
      balanceMinor: 0,
    });
    // A deposit paid, then a price drop refunded: still owes the lower price less what's paid.
    expect(orderRefunds(order(10000), [pay('deposit', 5000), pay('refund', 1000)])).toMatchObject({
      costRefundMinor: 1000,
      balanceMinor: 5000,
    });
    // Imported orders record no payments and count as paid: a refund lowers the cost.
    expect(orderRefunds(order(10000, 'complete'), [pay('refund', 2500)])).toMatchObject({
      costRefundMinor: 2500,
      balanceMinor: 0,
    });
  });

  it('come off the line they are for, or are spread by line cost', () => {
    const lines = [
      { id: 'a', costMinor: 6000 },
      { id: 'b', costMinor: 2000 },
    ];
    const paid = pay('payment', 8000);
    expect(lineRefunds(order(8000), lines, [paid, pay('refund', 1000, 'b')])).toEqual(
      new Map([
        ['a', 0],
        ['b', 1000],
      ]),
    );
    expect(lineRefunds(order(8000), lines, [paid, pay('refund', 800)])).toEqual(
      new Map([
        ['a', 600],
        ['b', 200],
      ]),
    );
    // An overpayment refund takes nothing off any line.
    expect(lineRefunds(order(8000), lines, [paid, pay('payment', 500), pay('refund', 500, 'a')])).toEqual(
      new Map([
        ['a', 0],
        ['b', 0],
      ]),
    );
  });

  it("lower one item's cost and its order line when the refund is for that item", () => {
    const { db, ctx, collectionId } = setup();
    const a = createItem(db, ctx, { category: 'rolling_stock', status: 'owned' });
    const b = createItem(db, ctx, { category: 'rolling_stock', status: 'owned' });
    const o = createOrder(db, ctx, {
      orderedOn: '2026-11-20',
      currency: 'USD',
      status: 'complete',
      subtotalMinor: 8000,
      totalMinor: 8000,
      lines: [
        { kind: 'item', itemId: a.id, unitPriceMinor: 6000 },
        { kind: 'item', itemId: b.id, unitPriceMinor: 2000 },
      ],
    });
    const lineB = o.lines[1]?.id ?? '';
    addPayment(db, ctx, o.id, { kind: 'payment', paidOn: '2026-11-20', amountMinor: 8000 });
    addPayment(db, ctx, o.id, { kind: 'refund', paidOn: '2026-11-30', amountMinor: 500, orderLineId: lineB });
    expect(getOrder(db, collectionId, o.id)).toMatchObject({ balanceDueMinor: 0, netTotalMinor: 7500 });
    expect(itemCost(db, collectionId, a.id).totalMinor).toBe(6000);
    expect(itemCost(db, collectionId, b.id).totalMinor).toBe(1500);
  });

  it('come off the cash in hand on a sale', () => {
    const { db, ctx } = setup();
    const a = createItem(db, ctx, { category: 'rolling_stock', status: 'owned' });
    const sale = createOrder(
      db,
      ctx,
      {
        direction: 'sale',
        orderedOn: '2026-11-22',
        currency: 'USD',
        status: 'complete',
        subtotalMinor: 5000,
        totalMinor: 5000,
        lines: [{ kind: 'item', itemId: a.id, unitPriceMinor: 5000 }],
      },
      { saleService: true },
    );
    const after = addPayment(db, ctx, sale.id, { kind: 'refund', paidOn: '2026-11-25', amountMinor: 1000 });
    expect(after).toMatchObject({ netProceedsMinor: 4000, balanceDueMinor: 0 });
    expect(after.lines[0]?.proceedsMinor).toBe(4000);
  });
});
