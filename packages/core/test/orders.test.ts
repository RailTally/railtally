import { afterEach, describe, expect, it } from 'vitest';
import {
  addModification,
  addPayment,
  allocateExtras,
  CoreError,
  createItem,
  createOrder,
  createPack,
  createProduct,
  createReference,
  deleteItem,
  deleteOrder,
  emptyTrash,
  getItem,
  getItemPurchase,
  getOrder,
  getTrackLot,
  itemCost,
  listItemSummaries,
  listOrderSummaries,
  listOrders,
  recordTrackMovement,
  removePayment,
  restoreOrder,
  setItemPrice,
  startPreorderOrder,
  updateOrder,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function errorCode(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof CoreError ? e.code : `not a CoreError: ${String(e)}`;
  }
}

function world() {
  const s = setup();
  const shop = createReference(s.db, s.ctx, 'retailer', { name: 'Hobby Shop', kind: 'store' });
  const a = createItem(s.db, s.ctx, { category: 'rolling_stock' });
  const b = createItem(s.db, s.ctx, { category: 'rolling_stock' });
  const c = createItem(s.db, s.ctx, { category: 'rolling_stock' });
  return { ...s, shop, a, b, c };
}

describe('allocation', () => {
  it('spreads shipping evenly (or by price) and tax, fees and discount by price, adding up exactly', () => {
    const order = {
      shippingMinor: 1000,
      taxMinor: 101,
      feesMinor: 40,
      discountMinor: 300,
      shippingCostMinor: 0,
      allocationMethod: 'even' as const,
    };
    const lines = [{ lineTotalMinor: 3000 }, { lineTotalMinor: 1000 }, { lineTotalMinor: 0 }];
    const even = allocateExtras(order, lines);
    expect(even.map((x) => x.allocShippingMinor)).toEqual([334, 333, 333]);
    // Tax, fees and discount follow the price whatever the shipping choice (§13 2026-12-18).
    expect(even.map((x) => x.allocTaxMinor)).toEqual([76, 25, 0]);
    expect(even.map((x) => x.allocFeesMinor)).toEqual([30, 10, 0]);
    expect(even.map((x) => x.allocDiscountMinor)).toEqual([225, 75, 0]);
    const byPrice = allocateExtras({ ...order, allocationMethod: 'by_price' }, lines);
    expect(byPrice.map((x) => x.allocShippingMinor)).toEqual([750, 250, 0]);
    expect(byPrice.map((x) => x.allocTaxMinor)).toEqual([76, 25, 0]);
    // A sale's postage follows the shipping choice too.
    const sale = allocateExtras({ ...order, shippingCostMinor: 900 }, lines);
    expect(sale.map((x) => x.allocShippingCostMinor)).toEqual([300, 300, 300]);
    // All lines free: everything falls back to even.
    const free = allocateExtras({ ...order, allocationMethod: 'by_price' }, [
      { lineTotalMinor: 0 },
      { lineTotalMinor: 0 },
    ]);
    expect(free.map((x) => x.allocShippingMinor)).toEqual([500, 500]);
    expect(free.map((x) => x.allocTaxMinor)).toEqual([51, 50]);
  });
});

describe('purchase orders', () => {
  it('stores lines and allocations, and warns (never fixes) when the receipt does not add up', () => {
    const { db, ctx, shop, a, b } = world();
    const order = createOrder(db, ctx, {
      retailerId: shop.id,
      orderedOn: '2026-11-20',
      currency: 'USD',
      allocationMethod: 'by_price',
      subtotalMinor: 6000,
      shippingMinor: 800,
      taxMinor: 480,
      totalMinor: 7280,
      lines: [
        { kind: 'item', itemId: a.id, unitPriceMinor: 4500 },
        { kind: 'item', itemId: b.id, unitPriceMinor: 1500 },
      ],
    });
    expect(order.warnings).toEqual([]);
    expect(order.lines.map((l) => [l.lineNo, l.lineTotalMinor, l.allocShippingMinor, l.allocTaxMinor])).toEqual([
      [1, 4500, 600, 360],
      [2, 1500, 200, 120],
    ]);
    expect(order.balanceDueMinor).toBe(7280);

    const off = updateOrder(db, ctx, order.id, { version: 1, totalMinor: 7300 });
    expect(off.totalMinor).toBe(7300);
    expect(off.warnings).toEqual([expect.objectContaining({ code: 'total_mismatch', expected: 7280, actual: 7300 })]);
  });

  it('keeps line ids across edits and refuses to drop a line something points at', () => {
    const { db, ctx, a, b, c } = world();
    const order = createOrder(db, ctx, {
      orderedOn: '2026-11-20',
      currency: 'USD',
      lines: [
        { kind: 'item', itemId: a.id, unitPriceMinor: 100 },
        { kind: 'parts', description: 'Trucks', quantity: 2, unitPriceMinor: 900 },
      ],
    });
    const [lineA, parts] = order.lines;
    const edited = updateOrder(db, ctx, order.id, {
      version: 1,
      lines: [
        { id: parts?.id, kind: 'parts', description: 'Trucks', quantity: 2, unitPriceMinor: 900 },
        { id: lineA?.id, kind: 'item', itemId: a.id, unitPriceMinor: 120 },
        { kind: 'item', itemId: b.id, unitPriceMinor: 50 },
      ],
    });
    expect(edited.lines.map((l) => [l.id === parts?.id, l.id === lineA?.id, l.lineNo, l.lineTotalMinor])).toEqual([
      [true, false, 1, 1800],
      [false, true, 2, 120],
      [false, false, 3, 50],
    ]);

    addModification(db, ctx, [c.id], { kind: 'truck_swap' });
    db.$client.prepare('update modifications set source_order_line_id = ?').run(parts?.id);
    expect(errorCode(() => updateOrder(db, ctx, order.id, { version: 2, lines: [] }))).toBe('validation_failed');
  });

  it('keeps an item on one purchase, and pack children off purchase lines', () => {
    const { db, ctx, a } = world();
    const line = { kind: 'item', itemId: a.id, unitPriceMinor: 100 };
    const first = createOrder(db, ctx, { orderedOn: '2026-11-20', currency: 'USD', lines: [line] });
    expect(errorCode(() => createOrder(db, ctx, { orderedOn: '2026-11-21', currency: 'USD', lines: [line] }))).toBe(
      'validation_failed',
    );
    expect(
      errorCode(() => createOrder(db, ctx, { orderedOn: '2026-11-21', currency: 'USD', lines: [line, line] })),
    ).toBe('validation_failed');
    // Deleting the first frees the item; restoring it then conflicts.
    deleteOrder(db, ctx, first.id);
    createOrder(db, ctx, { orderedOn: '2026-11-21', currency: 'USD', lines: [line] });
    expect(errorCode(() => restoreOrder(db, ctx, first.id))).toBe('validation_failed');

    const { children } = createPack(db, ctx, { name: 'Lot', children: [{ category: 'rolling_stock' }] });
    const child = { kind: 'item', itemId: children[0]?.id, unitPriceMinor: 1 };
    expect(errorCode(() => createOrder(db, ctx, { orderedOn: '2026-11-21', currency: 'USD', lines: [child] }))).toBe(
      'validation_failed',
    );
  });

  it('checks header rules: fx rate, sale-only fields, kinds', () => {
    const { db, ctx, a } = world();
    expect(errorCode(() => createOrder(db, ctx, { orderedOn: '2026-11-20', currency: 'USD', fxRateToBase: 1.1 }))).toBe(
      'validation_failed',
    );
    expect(createOrder(db, ctx, { orderedOn: '2026-11-20', currency: 'JPY', fxRateToBase: 0.0067 }).fxRateToBase).toBe(
      0.0067,
    );
    expect(
      errorCode(() => createOrder(db, ctx, { orderedOn: '2026-11-20', currency: 'USD', shippingCostMinor: 500 })),
    ).toBe('validation_failed');
    expect(
      errorCode(() => createOrder(db, ctx, { orderedOn: '2026-11-20', currency: 'USD', lines: [{ kind: 'item' }] })),
    ).toBe('validation_failed');
    expect(
      errorCode(() =>
        createOrder(db, ctx, {
          orderedOn: '2026-11-20',
          currency: 'USD',
          lines: [{ kind: 'expense', itemId: a.id }],
        }),
      ),
    ).toBe('validation_failed');
  });

  it('tracks payments, refunds and the balance due', () => {
    const { db, ctx, a } = world();
    const order = createOrder(db, ctx, {
      orderedOn: '2026-11-20',
      currency: 'USD',
      totalMinor: 10_000,
      lines: [{ kind: 'item', itemId: a.id, unitPriceMinor: 10_000 }],
    });
    addPayment(db, ctx, order.id, { kind: 'deposit', paidOn: '2026-11-20', amountMinor: 2000 });
    const paid = addPayment(db, ctx, order.id, { kind: 'balance', paidOn: '2026-11-28', amountMinor: 8000 });
    expect(paid.balanceDueMinor).toBe(0);
    // Paid in full, then a partial refund: it lowers what the order cost, nothing is owed again.
    const refunded = addPayment(db, ctx, order.id, { kind: 'refund', paidOn: '2026-12-01', amountMinor: 1500 });
    expect(refunded).toMatchObject({ balanceDueMinor: 0, costRefundMinor: 1500, netTotalMinor: 8500 });
    expect(refunded.lines[0]).toMatchObject({ costMinor: 10_000, refundMinor: 1500 });
    expect(itemCost(db, ctx.collectionId, a.id).totalMinor).toBe(8500);
    const eur = addPayment(db, ctx, order.id, {
      kind: 'payment',
      paidOn: '2026-12-01',
      amountMinor: 1,
      currency: 'EUR',
    });
    expect(eur.warnings.map((w) => w.code)).toContain('payment_other_currency');
    expect(removePayment(db, ctx, order.id, eur.payments.at(-1)?.id ?? '').payments).toHaveLength(3);
  });
});

describe('sales', () => {
  it('calculates net proceeds and flags a different amount received', () => {
    const { db, ctx, a, b } = world();
    const sale = createOrder(
      db,
      ctx,
      {
        direction: 'sale',
        orderedOn: '2026-11-22',
        currency: 'USD',
        shippingMinor: 1000,
        feesMinor: 780,
        shippingCostMinor: 850,
        totalMinor: 7000,
        lines: [
          { kind: 'item', itemId: a.id, unitPriceMinor: 4000 },
          { kind: 'item', itemId: b.id, unitPriceMinor: 2000 },
        ],
      },
      { saleService: true },
    ); // the sale arithmetic only; recordSale also marks items sold
    expect(sale.warnings).toEqual([]);
    expect(sale.netProceedsMinor).toBe(6000 + 1000 - 780 - 850);
    const received = updateOrder(db, ctx, sale.id, { version: 1, netReceivedMinor: 5300 });
    expect(received.netProceedsMinor).toBe(5300);
    expect(received.warnings.map((w) => w.code)).toEqual(['net_received_differs']);
    // The same item can be on one purchase and one sale.
    createOrder(db, ctx, {
      orderedOn: '2026-11-01',
      currency: 'USD',
      lines: [{ kind: 'item', itemId: a.id, unitPriceMinor: 3000 }],
    });
    expect(listOrders(db, ctx.collectionId, { direction: 'sale' })).toHaveLength(1);
    expect(getOrder(db, ctx.collectionId, sale.id).lines).toHaveLength(2);
  });
});

describe('track movements and order lines', () => {
  it('a purchase line brings its pieces with the order, not by hand (§13 2026-12-11)', () => {
    const { db, ctx } = world();
    const straight = createProduct(db, ctx, { category: 'track', name: 'Straight', piecesPerPack: 4 }).product;
    const lot = createItem(db, ctx, { productId: straight.id, trackingMode: 'lot' });
    const order = createOrder(db, ctx, {
      orderedOn: '2026-11-20',
      currency: 'USD',
      status: 'complete',
      lines: [{ kind: 'item', itemId: lot.id, quantity: 3, unitPriceMinor: 899 }],
    });
    const view = getTrackLot(db, ctx.collectionId, lot.id);
    expect(view.movements).toHaveLength(1);
    expect(view.movements[0]).toMatchObject({ orderLineId: order.lines[0]?.id, pieces: 12, toBucket: 'sealed' });
    const move = { occurredOn: '2026-11-20', to: { bucket: 'sealed' }, packs: 3, reason: 'purchase' };
    expect(errorCode(() => recordTrackMovement(db, ctx, lot.id, { ...move, orderLineId: order.lines[0]?.id }))).toBe(
      'validation_failed',
    );
    expect(errorCode(() => recordTrackMovement(db, ctx, lot.id, { ...move, orderLineId: 'nope' }))).toBe(
      'validation_failed',
    );
  });
});

describe('a preorder put on its first order from the item form', () => {
  it('makes one open order at the expected price with the deposit paid', () => {
    const { db, ctx, collectionId, shop } = world();
    const p = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    const order = startPreorderOrder(db, ctx, p.id, {
      retailerId: shop.id,
      orderNumber: 'PO-77',
      price: { amountMinor: 26995, currency: 'USD' },
      depositMinor: 5000,
    });
    expect(order).toMatchObject({ status: 'open', retailerId: shop.id, orderNumber: 'PO-77', totalMinor: 26995 });
    expect(order.payments).toHaveLength(1);
    expect(order.payments[0]).toMatchObject({ kind: 'deposit', amountMinor: 5000 });
    expect(order.balanceDueMinor).toBe(21995);
    expect(getItemPurchase(db, collectionId, p.id)).toMatchObject({ orderId: order.id, lineTotalMinor: 26995 });
  });

  it('needs no deposit, seller or order number', () => {
    const { db, ctx } = world();
    const p = createItem(db, ctx, { category: 'rolling_stock', status: 'preordered' });
    const order = startPreorderOrder(db, ctx, p.id, { price: { amountMinor: 4000, currency: 'USD' } });
    expect(order.payments).toEqual([]);
    expect(order.balanceDueMinor).toBe(4000);
  });

  it('refuses an item that is not a preorder, one already on an order, or a deposit above the price', () => {
    const { db, ctx, a } = world();
    const price = { amountMinor: 4000, currency: 'USD' };
    expect(errorCode(() => startPreorderOrder(db, ctx, a.id, { price }))).toBe('validation_failed');
    const p = createItem(db, ctx, { category: 'rolling_stock', status: 'preordered' });
    expect(errorCode(() => startPreorderOrder(db, ctx, p.id, { price, depositMinor: 4001 }))).toBe('validation_failed');
    startPreorderOrder(db, ctx, p.id, { price });
    expect(errorCode(() => startPreorderOrder(db, ctx, p.id, { price }))).toBe('validation_failed');
  });
});

describe('price paid, set from the item', () => {
  it('keeps the price on the item when it is on no order, and makes no order', () => {
    const { db, ctx, collectionId, a } = world();
    expect(getItemPurchase(db, collectionId, a.id)).toBeNull();
    expect(setItemPrice(db, ctx, a.id, { amountMinor: 4500, currency: 'USD' })).toBeNull();
    expect(listOrders(db, collectionId)).toEqual([]);
    expect(getItem(db, collectionId, a.id)).toMatchObject({ pricePaidMinor: 4500, pricePaidCurrency: 'USD' });
    expect(itemCost(db, collectionId, a.id)).toMatchObject({ totalMinor: 4500, estimated: false });
    expect(itemCost(db, collectionId, a.id).parts[0]).toMatchObject({ source: 'price_paid' });
    setItemPrice(db, ctx, a.id, null);
    expect(itemCost(db, collectionId, a.id).totalMinor).toBeNull();
  });

  it("lets an order line take over from the item's own price", () => {
    const { db, ctx, collectionId, a } = world();
    setItemPrice(db, ctx, a.id, { amountMinor: 4500, currency: 'USD' });
    createOrder(db, ctx, {
      orderedOn: '2026-11-24',
      currency: 'USD',
      shippingMinor: 500,
      totalMinor: 5300,
      lines: [{ kind: 'item', itemId: a.id, unitPriceMinor: 4800 }],
    });
    expect(itemCost(db, collectionId, a.id)).toMatchObject({ totalMinor: 5300 });
    expect(itemCost(db, collectionId, a.id).parts[0]).toMatchObject({ source: 'purchase' });
  });

  it('keeps an imported opening-balance order consistent, and leaves other lines alone', () => {
    const { db, ctx, collectionId, a, b } = world();
    const order = createOrder(db, ctx, {
      orderedOn: '2026-11-24',
      currency: 'USD',
      subtotalMinor: 30000,
      totalMinor: 30000,
      lines: [
        { kind: 'item', itemId: a.id, unitPriceMinor: 18301 },
        { kind: 'item', itemId: b.id, unitPriceMinor: 11699 },
      ],
    });
    setItemPrice(db, ctx, a.id, { amountMinor: 18000, currency: 'USD' });
    const after = getOrder(db, collectionId, order.id);
    expect(after).toMatchObject({ subtotalMinor: 29699, totalMinor: 29699, warnings: [] });
    expect(after.lines.map((l) => l.lineTotalMinor)).toEqual([18000, 11699]);
    expect(errorCode(() => setItemPrice(db, ctx, a.id, { amountMinor: 1, currency: 'EUR' }))).toBe('validation_failed');
    // Removing one item's price drops its line but keeps the order for the other.
    setItemPrice(db, ctx, a.id, null);
    expect(getOrder(db, collectionId, order.id)).toMatchObject({
      totalMinor: 11699,
      lines: [expect.objectContaining({ itemId: b.id })],
    });
  });

  it('refuses items that came in a pack', () => {
    const { db, ctx } = world();
    const { children } = createPack(db, ctx, { name: 'Lot', children: [{ category: 'rolling_stock' }] });
    expect(errorCode(() => setItemPrice(db, ctx, children[0]?.id ?? '', { amountMinor: 1, currency: 'USD' }))).toBe(
      'validation_failed',
    );
  });
});

describe('foreign-currency orders (what it cost you in base)', () => {
  it('turns the base total into the order rate, and item costs follow it', () => {
    const { db, ctx, a, b } = world();
    const order = createOrder(db, ctx, {
      orderedOn: '2026-11-20',
      currency: 'EUR',
      totalMinor: 10000,
      totalBaseMinor: 10850,
      lines: [
        { kind: 'item', itemId: a.id, unitPriceMinor: 6000 },
        { kind: 'item', itemId: b.id, unitPriceMinor: 4000 },
      ],
    });
    expect(order.fxRateToBase).toBeCloseTo(1.085, 10);
    expect(order.totalBaseMinor).toBe(10850);
    expect(order.baseCurrency).toBe('USD');
    expect(itemCost(db, ctx.collectionId, a.id).totalMinor).toBe(6510);
    expect(itemCost(db, ctx.collectionId, b.id).totalMinor).toBe(4340);
  });

  it('works across currencies with different decimals (JPY)', () => {
    const { db, ctx } = world();
    const order = createOrder(db, ctx, {
      orderedOn: '2026-11-20',
      currency: 'JPY',
      totalMinor: 15000,
      totalBaseMinor: 9990,
    });
    expect(order.totalBaseMinor).toBe(9990);
  });

  it('needs a total first, refuses zero, and drops the rate when switched to base', () => {
    const { db, ctx } = world();
    expect(
      errorCode(() => createOrder(db, ctx, { orderedOn: '2026-11-20', currency: 'EUR', totalBaseMinor: 500 })),
    ).toBe('validation_failed');
    expect(
      errorCode(() =>
        createOrder(db, ctx, { orderedOn: '2026-11-20', currency: 'EUR', totalMinor: 500, totalBaseMinor: 0 }),
      ),
    ).toBe('validation_failed');
    const o = createOrder(db, ctx, { orderedOn: '2026-11-20', currency: 'EUR', totalMinor: 500, totalBaseMinor: 540 });
    const usd = updateOrder(db, ctx, o.id, { version: o.version, currency: 'USD' });
    expect(usd.fxRateToBase).toBeNull();
    expect(usd.totalBaseMinor).toBe(500);
  });

  it('a foreign order without a base total has an unknown base total', () => {
    const { db, ctx } = world();
    const o = createOrder(db, ctx, { orderedOn: '2026-11-20', currency: 'EUR', totalMinor: 500 });
    expect(o.totalBaseMinor).toBeNull();
  });
});

describe('order summaries (list screen)', () => {
  it('adds retailer name, line counts and balance due', () => {
    const { db, ctx, shop, a, b } = world();
    const o = createOrder(db, ctx, {
      orderedOn: '2026-11-20',
      currency: 'USD',
      retailerId: shop.id,
      totalMinor: 5000,
      lines: [
        { kind: 'item', itemId: a.id, unitPriceMinor: 3000 },
        { kind: 'item', itemId: b.id, unitPriceMinor: 1500 },
        { kind: 'parts', description: 'Couplers', unitPriceMinor: 500 },
      ],
    });
    addPayment(db, ctx, o.id, { kind: 'deposit', paidOn: '2026-11-20', amountMinor: 2000 });
    addPayment(db, ctx, o.id, { kind: 'refund', paidOn: '2026-11-21', amountMinor: 500 });
    const [row] = listOrderSummaries(db, ctx.collectionId);
    expect(row).toMatchObject({
      retailerName: 'Hobby Shop',
      itemCount: 2,
      otherLineCount: 1,
      // The 500 refund lowered the cost to 4500 (nothing was overpaid); paid 2000, got 500
      // back: 4500 − 1500 still owed.
      balanceDueMinor: 3000,
      costRefundMinor: 500,
      totalBaseMinor: 5000,
    });
  });
});

describe('per-line cost', () => {
  it('reports each line with its share of extras, in order and base currency', () => {
    const { db, ctx, a, b } = world();
    const o = createOrder(db, ctx, {
      orderedOn: '2026-11-20',
      currency: 'EUR',
      shippingMinor: 1000,
      totalMinor: 11000,
      totalBaseMinor: 12100,
      lines: [
        { kind: 'item', itemId: a.id, unitPriceMinor: 6000 },
        { kind: 'item', itemId: b.id, unitPriceMinor: 4000 },
      ],
    });
    expect(o.lines.map((l) => l.costMinor)).toEqual([6500, 4500]);
    expect(o.lines.map((l) => l.costBaseMinor)).toEqual([7150, 4950]);
    expect(getItemPurchase(db, ctx.collectionId, a.id)).toMatchObject({ shippingMinor: 500, taxMinor: 0 });
  });
});

describe('balance due', () => {
  it('treats a complete order with no payments as paid, an open one as owing', () => {
    const { db, ctx } = world();
    const done = createOrder(db, ctx, {
      orderedOn: '2026-11-20',
      currency: 'USD',
      status: 'complete',
      totalMinor: 900,
    });
    const open = createOrder(db, ctx, { orderedOn: '2026-11-20', currency: 'USD', status: 'open', totalMinor: 900 });
    expect(done.balanceDueMinor).toBe(0);
    expect(open.balanceDueMinor).toBe(900);
    const part = addPayment(db, ctx, done.id, { kind: 'payment', paidOn: '2026-11-20', amountMinor: 400 });
    expect(part.balanceDueMinor).toBe(500);
    const summaries = listOrderSummaries(db, ctx.collectionId);
    expect(summaries.find((o) => o.id === open.id)?.balanceDueMinor).toBe(900);
    expect(summaries.find((o) => o.id === done.id)?.balanceDueMinor).toBe(500);
  });
});

describe("each item's own balance on a shared order (2026-12-03)", () => {
  const twoPreorders = () => {
    const w = world();
    const order = createOrder(w.db, w.ctx, {
      retailerId: w.shop.id,
      orderNumber: '001313548',
      orderedOn: '2026-11-20',
      currency: 'USD',
      status: 'open',
      subtotalMinor: 41998,
      totalMinor: 41998,
      lines: [
        { kind: 'item', itemId: w.a.id, unitPriceMinor: 20999 },
        { kind: 'item', itemId: w.b.id, unitPriceMinor: 20999 },
      ],
    });
    const [lineA, lineB] = order.lines;
    if (!lineA || !lineB) throw new Error('two lines expected');
    return { ...w, order, lineA, lineB };
  };
  const owed = (o: { lines: { itemId: string | null; balanceDueMinor: number }[] }) =>
    o.lines.map((l) => l.balanceDueMinor);

  it('owes each item its own price when nothing is paid', () => {
    const { order } = twoPreorders();
    expect(order.balanceDueMinor).toBe(41998);
    expect(owed(order)).toEqual([20999, 20999]);
  });

  it("takes a deposit for one item off that item only; whole-order payments are shared by what's owed", () => {
    const { db, ctx, collectionId, order, lineA } = twoPreorders();
    let o = addPayment(db, ctx, order.id, {
      kind: 'deposit',
      paidOn: '2026-11-20',
      amountMinor: 5000,
      orderLineId: lineA.id,
    });
    expect(o.payments[0]?.orderLineId).toBe(lineA.id);
    expect(owed(o)).toEqual([15999, 20999]);
    // 10000 for the whole order, split 15999 : 20999.
    o = addPayment(db, ctx, order.id, { kind: 'payment', paidOn: '2026-11-21', amountMinor: 10000 });
    expect(owed(o)).toEqual([11675, 15323]);
    expect(owed(o).reduce((a, b) => a + b, 0)).toBe(o.balanceDueMinor);
    // The item summaries show the same per item.
    const sums = listItemSummaries(db, collectionId, { status: ['owned', 'preordered'] });
    const forA = sums.find((s) => s.id === o.lines[0]?.itemId)?.purchase;
    expect(forA).toMatchObject({ orderBalanceDueMinor: 26998, itemBalanceDueMinor: 11675 });
  });

  it('owes nothing on any line once the order is paid, even if one item was overpaid', () => {
    const { db, ctx, order, lineA } = twoPreorders();
    addPayment(db, ctx, order.id, { kind: 'deposit', paidOn: '2026-11-20', amountMinor: 30000, orderLineId: lineA.id });
    const o = addPayment(db, ctx, order.id, { kind: 'balance', paidOn: '2026-11-22', amountMinor: 11998 });
    expect(o.balanceDueMinor).toBe(0);
    expect(owed(o)).toEqual([0, 0]);
  });

  it("refuses a line from another order, and moves a removed line's payment to the whole order", () => {
    const { db, ctx, collectionId, order, lineA, lineB, c } = twoPreorders();
    const other = createOrder(db, ctx, {
      orderedOn: '2026-11-20',
      currency: 'USD',
      status: 'open',
      totalMinor: 1000,
      lines: [{ kind: 'item', itemId: c.id, unitPriceMinor: 1000 }],
    });
    const otherLine = other.lines[0]?.id;
    expect(
      errorCode(() =>
        addPayment(db, ctx, order.id, {
          kind: 'deposit',
          paidOn: '2026-11-20',
          amountMinor: 100,
          orderLineId: otherLine,
        }),
      ),
    ).toBe('validation_failed');
    const paid = addPayment(db, ctx, order.id, {
      kind: 'deposit',
      paidOn: '2026-11-20',
      amountMinor: 5000,
      orderLineId: lineB.id,
    });
    const after = updateOrder(db, ctx, order.id, {
      version: getOrder(db, collectionId, order.id).version,
      subtotalMinor: 20999,
      totalMinor: 20999,
      lines: [{ id: lineA.id, kind: 'item', itemId: lineA.itemId, unitPriceMinor: 20999 }],
    });
    expect(after.payments.find((p) => p.id === paid.payments[0]?.id)?.orderLineId).toBeNull();
    expect(owed(after)).toEqual([15999]);
  });

  it('ties the item form deposit to the item', () => {
    const { db, ctx } = world();
    const p = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    const o = startPreorderOrder(db, ctx, p.id, { price: { amountMinor: 26995, currency: 'USD' }, depositMinor: 5000 });
    expect(o.payments[0]?.orderLineId).toBe(o.lines[0]?.id);
    expect(owed(o)).toEqual([21995]);
  });
});

describe('an item in the trash that an order lists', () => {
  it('is still named on the order, and goes for good once its order is trashed too', () => {
    const { db, ctx, shop } = world();
    const loco = createItem(db, ctx, { category: 'locomotive', name: 'T1 4-8-4' });
    const order = createOrder(db, ctx, {
      retailerId: shop.id,
      orderedOn: '2026-12-05',
      currency: 'USD',
      lines: [{ kind: 'item', itemId: loco.id, unitPriceMinor: 2999 }],
    });
    expect(getOrder(db, ctx.collectionId, order.id).lines[0]).toMatchObject({
      itemName: 'T1 4-8-4',
      itemInTrash: false,
    });

    deleteItem(db, ctx, loco.id);
    expect(getOrder(db, ctx.collectionId, order.id).lines[0]).toMatchObject({
      itemName: 'T1 4-8-4',
      itemInTrash: true,
    });
    // A live order still lists it: Empty trash keeps it.
    expect(emptyTrash(db, ctx)).toMatchObject({ deleted: 0, kept: [{ id: loco.id }] });

    deleteOrder(db, ctx, order.id);
    expect(emptyTrash(db, ctx)).toMatchObject({ deleted: 2, kept: [] });
  });

  it('stays on its order when the order is edited, but cannot go on another one', () => {
    const { db, ctx, shop, a, b } = world();
    const order = createOrder(db, ctx, {
      retailerId: shop.id,
      orderedOn: '2026-12-05',
      currency: 'USD',
      lines: [
        { kind: 'item', itemId: a.id, unitPriceMinor: 2999 },
        { kind: 'item', itemId: b.id, unitPriceMinor: 1000 },
      ],
    });
    deleteItem(db, ctx, a.id);
    const [lineA, lineB] = order.lines;
    const edited = updateOrder(db, ctx, order.id, {
      version: order.version,
      notes: 'Edited after the T1 went to the trash',
      lines: [
        { id: lineA?.id, kind: 'item', itemId: a.id, unitPriceMinor: 2999 },
        { id: lineB?.id, kind: 'item', itemId: b.id, unitPriceMinor: 1200 },
      ],
    });
    expect(edited.lines.map((l) => [l.itemInTrash, l.lineTotalMinor])).toEqual([
      [true, 2999],
      [false, 1200],
    ]);
    expect(
      errorCode(() =>
        createOrder(db, ctx, {
          orderedOn: '2026-12-05',
          currency: 'USD',
          lines: [{ kind: 'item', itemId: a.id, unitPriceMinor: 100 }],
        }),
      ),
    ).toBe('validation_failed');
  });
});
