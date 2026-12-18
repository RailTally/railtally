import { afterEach, describe, expect, it } from 'vitest';
import {
  addPayment,
  allocateExtras,
  billItems,
  createItem,
  createOrder,
  getOrder,
  receiveItems,
  updateOrder,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

// Ships later (data-model §13 2026-12-18): a preorder on an order with in-stock items doesn't
// take any of the shipping charged now. Tax, fees and discount still go by price on every line.

describe('allocateExtras with lines that ship later', () => {
  const order = {
    shippingMinor: 1233,
    taxMinor: 300,
    feesMinor: 0,
    discountMinor: 0,
    shippingCostMinor: 0,
    allocationMethod: 'even' as const,
  };
  const lines = [
    { lineTotalMinor: 3000, shipsLater: false },
    { lineTotalMinor: 1000, shipsLater: false },
    { lineTotalMinor: 20000, shipsLater: true },
  ];

  it('spreads shipping only over the lines shipping now, tax over every line', () => {
    const even = allocateExtras(order, lines);
    expect(even.map((x) => x.allocShippingMinor)).toEqual([617, 616, 0]);
    expect(even.map((x) => x.allocTaxMinor)).toEqual([38, 12, 250]);
    const byPrice = allocateExtras({ ...order, allocationMethod: 'by_price' }, lines);
    expect(byPrice.map((x) => x.allocShippingMinor)).toEqual([925, 308, 0]);
  });

  it('spreads shipping over every line when all of them ship later', () => {
    const later = lines.map((l) => ({ ...l, shipsLater: true }));
    expect(allocateExtras(order, later).map((x) => x.allocShippingMinor)).toEqual([411, 411, 411]);
  });

  it('spreads by-price shipping evenly over the lines shipping now when none of them has a price', () => {
    const free = [
      { lineTotalMinor: 0, shipsLater: false },
      { lineTotalMinor: 0, shipsLater: false },
      { lineTotalMinor: 5000, shipsLater: true },
    ];
    const res = allocateExtras({ ...order, allocationMethod: 'by_price' }, free);
    expect(res.map((x) => x.allocShippingMinor)).toEqual([617, 616, 0]);
  });
});

/** Two box cars in stock and a preordered locomotive on one shop order (a Midwest invoice). */
function mixedOrder() {
  const s = setup();
  const car1 = createItem(s.db, s.ctx, { category: 'rolling_stock' });
  const car2 = createItem(s.db, s.ctx, { category: 'rolling_stock' });
  const loco = createItem(s.db, s.ctx, { category: 'locomotive', status: 'preordered' });
  const order = createOrder(s.db, s.ctx, {
    orderedOn: '2026-12-10',
    currency: 'USD',
    status: 'open',
    subtotalMinor: 24000,
    shippingMinor: 1233,
    totalMinor: 25233,
    lines: [
      { kind: 'item', itemId: car1.id, unitPriceMinor: 3000 },
      { kind: 'item', itemId: car2.id, unitPriceMinor: 3000 },
      { kind: 'item', itemId: loco.id, unitPriceMinor: 18000 },
    ],
  });
  return { ...s, car1, car2, loco, order };
}

describe('order lines that ship later', () => {
  it('marks a new purchase line for a preordered item, and keeps the shipping off it', () => {
    const { order, loco } = mixedOrder();
    const line = order.lines.find((l) => l.itemId === loco.id);
    expect(line?.shipsLater).toBe(true);
    expect(order.lines.map((l) => [l.shipsLater, l.allocShippingMinor])).toEqual([
      [false, 617],
      [false, 616],
      [true, 0],
    ]);
  });

  it('takes the tick as given, and keeps it on an edit that leaves it out', () => {
    const { db, ctx, order, loco } = mixedOrder();
    const lines = order.lines.map((l) => ({
      id: l.id,
      kind: l.kind,
      itemId: l.itemId,
      unitPriceMinor: l.unitPriceMinor,
    }));
    let edited = updateOrder(db, ctx, order.id, { version: order.version, notes: 'x', lines });
    expect(edited.lines.find((l) => l.itemId === loco.id)?.shipsLater).toBe(true);
    edited = updateOrder(db, ctx, order.id, {
      version: edited.version,
      lines: lines.map((l) => ({ ...l, shipsLater: false })),
    });
    expect(edited.lines.map((l) => l.allocShippingMinor)).toEqual([411, 411, 411]);
  });

  it("doesn't mark a line for an item that isn't preordered, or a parts line", () => {
    const { db, ctx } = mixedOrder();
    const other = createItem(db, ctx, { category: 'rolling_stock' });
    const order = createOrder(db, ctx, {
      orderedOn: '2026-12-10',
      currency: 'USD',
      lines: [
        { kind: 'item', itemId: other.id, unitPriceMinor: 1000 },
        { kind: 'parts', description: 'Couplers', unitPriceMinor: 500 },
      ],
    });
    expect(order.lines.map((l) => l.shipsLater)).toEqual([false, false]);
  });

  it('ships with the order that bills it: a billed line no longer ships later', () => {
    const { db, ctx, order, loco } = mixedOrder();
    const res = receiveItems(db, ctx, {
      itemIds: [loco.id],
      receivedOn: '2026-12-18',
      payBalance: false,
      billing: { target: { kind: 'new', orderNumber: 'B2', orderedOn: '2026-12-17', shippingMinor: 1500 } },
    });
    const billedId = res.orders.find((o) => o.orderId !== order.id)?.orderId ?? '';
    const billed = getOrder(db, ctx.collectionId, billedId);
    const line = billed.lines.find((l) => l.itemId === loco.id);
    // It carried no shipping from the first order, and takes all of the new order's.
    expect(line).toMatchObject({ shipsLater: false, allocShippingMinor: 1500 });
  });
});

describe('a whole-order payment on an order with lines that ship later', () => {
  it('pays off the lines shipping now first (Midwest: two box cars and a preordered MP15AC)', () => {
    const { db, ctx } = setup();
    const car1 = createItem(db, ctx, { category: 'rolling_stock' });
    const car2 = createItem(db, ctx, { category: 'rolling_stock' });
    const loco = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    let order = createOrder(db, ctx, {
      orderedOn: '2026-12-10',
      currency: 'USD',
      status: 'open',
      subtotalMinor: 25979,
      shippingMinor: 1233,
      totalMinor: 27212,
      lines: [
        { kind: 'item', itemId: car1.id, unitPriceMinor: 3641 },
        { kind: 'item', itemId: car2.id, unitPriceMinor: 3641 },
        { kind: 'item', itemId: loco.id, unitPriceMinor: 18697 },
      ],
    });
    const locoLine = order.lines.find((l) => l.itemId === loco.id)?.id ?? null;
    addPayment(db, ctx, order.id, { kind: 'deposit', paidOn: '2026-12-10', amountMinor: 935, orderLineId: locoLine });
    order = addPayment(db, ctx, order.id, { kind: 'payment', paidOn: '2026-12-10', amountMinor: 8515 });
    expect(order.lines.map((l) => l.balanceDueMinor)).toEqual([0, 0, 17762]);
    expect(order.balanceDueMinor).toBe(17762);
    expect(order.lines.map((l) => l.paidMinor)).toEqual([4258, 4257, 935]);
  });

  it('puts what is left after the lines shipping now on the ones shipping later', () => {
    const { db, ctx, order, loco } = mixedOrder();
    const res = addPayment(db, ctx, order.id, { kind: 'payment', paidOn: '2026-12-10', amountMinor: 10000 });
    // The box cars owe 3617 + 3616; the other 2767 goes on the locomotive.
    expect(res.lines.map((l) => l.balanceDueMinor)).toEqual([0, 0, 18000 - 2767]);
    expect(res.lines.find((l) => l.itemId === loco.id)?.paidMinor).toBe(2767);
  });
});

describe('a preorder with no order yet, billed on an order with items in stock', () => {
  it('ships with that order: it takes its share of the shipping (Codex adversarial review of 10468b1)', () => {
    const { db, ctx } = setup();
    const car = createItem(db, ctx, { category: 'rolling_stock' });
    const loco = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    const order = createOrder(db, ctx, {
      orderedOn: '2026-12-10',
      currency: 'USD',
      subtotalMinor: 3000,
      shippingMinor: 1000,
      totalMinor: 4000,
      lines: [{ kind: 'item', itemId: car.id, unitPriceMinor: 3000 }],
    });
    const billed = billItems(db, ctx, {
      items: [{ itemId: loco.id, priceMinor: 18000 }],
      target: { kind: 'existing', orderId: order.id },
    });
    const line = billed.lines.find((l) => l.itemId === loco.id);
    expect(line).toMatchObject({ shipsLater: false, allocShippingMinor: 500 });
  });
});

describe('a preorder billed on the order it is on', () => {
  it('ships now when shipping is charged for it, and keeps shipping later when none is', () => {
    const { db, ctx, order, loco } = mixedOrder();
    let billed = billItems(db, ctx, { items: [{ itemId: loco.id }], target: { kind: 'same' } });
    expect(billed.lines.find((l) => l.itemId === loco.id)).toMatchObject({ shipsLater: true, allocShippingMinor: 0 });
    billed = billItems(db, ctx, { items: [{ itemId: loco.id }], target: { kind: 'same', shippingMinor: 1500 } });
    // 12.33 + 15.00 now spread over all three lines (Antigravity review of 10468b1).
    expect(billed.id).toBe(order.id);
    expect(billed.lines.map((l) => [l.shipsLater, l.allocShippingMinor])).toEqual([
      [false, 911],
      [false, 911],
      [false, 911],
    ]);
  });
});
