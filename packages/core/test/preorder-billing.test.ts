import { afterEach, describe, expect, it } from 'vitest';
import {
  addPayment,
  billItems,
  CoreError,
  changeItemStatus,
  createItem,
  createOrder,
  getItemPurchase,
  getOrder,
  itemCost,
  receiveItems,
  updateOrder,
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

/** A Trainworld-style preorder: two locomotives and a caboose on one open order, deposits per item. */
function preorder() {
  const s = setup();
  const loco1 = createItem(s.db, s.ctx, { category: 'locomotive', status: 'preordered' });
  const loco2 = createItem(s.db, s.ctx, { category: 'locomotive', status: 'preordered' });
  const caboose = createItem(s.db, s.ctx, { category: 'rolling_stock', status: 'preordered' });
  let order = createOrder(s.db, s.ctx, {
    orderedOn: '2026-06-01',
    currency: 'USD',
    status: 'open',
    orderNumber: '001313548',
    subtotalMinor: 42999,
    totalMinor: 42999,
    lines: [
      { kind: 'item', itemId: loco1.id, unitPriceMinor: 20000 },
      { kind: 'item', itemId: loco2.id, unitPriceMinor: 20000 },
      { kind: 'item', itemId: caboose.id, unitPriceMinor: 2999 },
    ],
  });
  const lineOf = (itemId: string) => order.lines.find((l) => l.itemId === itemId)?.id ?? null;
  addPayment(s.db, s.ctx, order.id, {
    kind: 'deposit',
    paidOn: '2026-06-01',
    amountMinor: 5000,
    orderLineId: lineOf(loco1.id),
  });
  order = addPayment(s.db, s.ctx, order.id, {
    kind: 'deposit',
    paidOn: '2026-06-01',
    amountMinor: 1000,
    orderLineId: lineOf(caboose.id),
  });
  return { ...s, loco1, loco2, caboose, order };
}

describe('billing a preorder on a new order when it arrives', () => {
  it('moves the item, its deposit and its cost to the new order and links back', () => {
    const { db, ctx, caboose, order } = preorder();
    const res = receiveItems(db, ctx, {
      itemIds: [caboose.id],
      receivedOn: '2026-12-04',
      payBalance: true,
      billing: {
        target: { kind: 'new', orderNumber: '001701288', orderedOn: '2026-12-03', shippingMinor: 899, taxMinor: 277 },
      },
    });
    const billedId = res.orders.find((o) => o.orderId !== order.id)?.orderId ?? '';
    const billed = getOrder(db, ctx.collectionId, billedId);
    expect(billed).toMatchObject({
      orderNumber: '001701288',
      totalMinor: 4175,
      status: 'complete',
      balanceDueMinor: 0,
    });
    expect(billed.warnings).toEqual([]);
    expect(billed.lines).toHaveLength(1);
    expect(billed.lines[0]).toMatchObject({
      itemId: caboose.id,
      lineTotalMinor: 2999,
      itemStatus: 'owned',
      fromOrder: { id: order.id, orderNumber: '001313548' },
    });
    // The deposit came along (marked with the preorder's number); the rest was paid on arrival.
    expect(billed.payments.map((p) => [p.kind, p.amountMinor, p.reference])).toEqual([
      ['deposit', 1000, '001313548'],
      ['balance', 3175, null],
    ]);

    const left = getOrder(db, ctx.collectionId, order.id);
    expect(left).toMatchObject({ totalMinor: 40000, subtotalMinor: 40000, status: 'partially_received' });
    expect(left.lines.map((l) => l.itemStatus)).toEqual(['preordered', 'preordered']);
    expect(left.payments).toHaveLength(1); // loco 1's deposit stays
    expect(left.balanceDueMinor).toBe(35000);
    expect(left.billedElsewhere).toEqual([expect.objectContaining({ itemId: caboose.id, orderId: billedId })]);

    // What the caboose cost: price + its own shipping and tax, counted once.
    expect(itemCost(db, ctx.collectionId, caboose.id).totalMinor).toBe(4175);
    expect(getItemPurchase(db, ctx.collectionId, caboose.id)).toMatchObject({
      orderId: billedId,
      preorderedOn: { orderId: order.id, orderNumber: '001313548' },
    });
  });

  it('can take a new price, and completes the preorder order once nothing is left on it', () => {
    const { db, ctx, loco1, loco2, caboose, order } = preorder();
    receiveItems(db, ctx, {
      itemIds: [loco1.id, loco2.id, caboose.id],
      receivedOn: '2026-12-04',
      billing: {
        target: { kind: 'new', orderNumber: 'X1', orderedOn: '2026-12-03', shippingMinor: 1500 },
        prices: { [loco1.id]: 21000 },
      },
    });
    const left = getOrder(db, ctx.collectionId, order.id);
    expect(left).toMatchObject({ status: 'complete', totalMinor: 0 });
    const billedId = getItemPurchase(db, ctx.collectionId, loco1.id)?.orderId ?? '';
    const billed = getOrder(db, ctx.collectionId, billedId);
    expect(billed.totalMinor).toBe(21000 + 20000 + 2999 + 1500);
    expect(billed.lines.map((l) => l.lineTotalMinor)).toEqual([21000, 20000, 2999]);
    expect(billed.payments.map((p) => p.amountMinor).sort()).toEqual([1000, 5000]);
  });
});

describe('payments for the whole preorder order', () => {
  it('stay while items are left on it, and follow the last item off it', () => {
    const s = setup();
    const a = createItem(s.db, s.ctx, { category: 'rolling_stock', status: 'preordered' });
    const b = createItem(s.db, s.ctx, { category: 'rolling_stock', status: 'preordered' });
    const order = createOrder(s.db, s.ctx, {
      orderedOn: '2026-06-01',
      currency: 'USD',
      status: 'open',
      orderNumber: 'P1',
      subtotalMinor: 3000,
      totalMinor: 3000,
      lines: [
        { kind: 'item', itemId: a.id, unitPriceMinor: 1000 },
        { kind: 'item', itemId: b.id, unitPriceMinor: 2000 },
      ],
    });
    addPayment(s.db, s.ctx, order.id, { kind: 'deposit', paidOn: '2026-06-01', amountMinor: 500 });
    const target = { kind: 'new' as const, orderedOn: '2026-12-01' };
    billItems(s.db, s.ctx, { items: [{ itemId: a.id }], target });
    expect(getOrder(s.db, s.ctx.collectionId, order.id).payments).toHaveLength(1);
    const last = billItems(s.db, s.ctx, { items: [{ itemId: b.id }], target });
    expect(getOrder(s.db, s.ctx.collectionId, order.id)).toMatchObject({ status: 'complete', payments: [] });
    expect(last.payments.map((p) => [p.amountMinor, p.reference])).toEqual([[500, 'P1']]);
  });
});

describe('billing on the same order', () => {
  it('updates the price and adds shipping and tax charged now', () => {
    const { db, ctx, loco1, order } = preorder();
    receiveItems(db, ctx, {
      itemIds: [loco1.id],
      receivedOn: '2026-12-04',
      billing: { target: { kind: 'same', shippingMinor: 1200, taxMinor: 300 }, prices: { [loco1.id]: 21000 } },
    });
    const after = getOrder(db, ctx.collectionId, order.id);
    expect(after).toMatchObject({
      shippingMinor: 1200,
      taxMinor: 300,
      subtotalMinor: 43999,
      totalMinor: 45499,
      status: 'partially_received',
    });
    expect(after.warnings).toEqual([]);
    expect(after.lines.find((l) => l.itemId === loco1.id)?.lineTotalMinor).toBe(21000);
  });

  it('needs all the items on one order', () => {
    const { db, ctx, loco1 } = preorder();
    const other = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    createOrder(db, ctx, {
      orderedOn: '2026-06-01',
      currency: 'USD',
      status: 'open',
      totalMinor: 100,
      subtotalMinor: 100,
      lines: [{ kind: 'item', itemId: other.id, unitPriceMinor: 100 }],
    });
    expect(
      errorOf(() =>
        billItems(db, ctx, { items: [{ itemId: loco1.id }, { itemId: other.id }], target: { kind: 'same' } }),
      ),
    ).toBe('orders.billSameOneOrder');
  });
});

describe('billing on an order that is already entered', () => {
  it('moves the line in and leaves that order its own totals', () => {
    const { db, ctx, caboose, order } = preorder();
    // Entered from the receipt first: shipping, tax and the total, but the caboose couldn't be added.
    const receipt = createOrder(db, ctx, {
      orderedOn: '2026-12-03',
      currency: 'USD',
      status: 'complete',
      orderNumber: '001701288',
      subtotalMinor: 2999,
      shippingMinor: 899,
      taxMinor: 277,
      totalMinor: 4175,
      lines: [],
    });
    const billed = billItems(db, ctx, {
      items: [{ itemId: caboose.id }],
      target: { kind: 'existing', orderId: receipt.id },
    });
    expect(billed.totalMinor).toBe(4175);
    expect(billed.warnings).toEqual([]);
    expect(billed.lines[0]?.fromOrder?.id).toBe(order.id);
    // Billing alone doesn't mark it arrived.
    expect(billed.lines[0]?.itemStatus).toBe('preordered');
    expect(getOrder(db, ctx.collectionId, order.id).totalMinor).toBe(40000);
  });

  it('works for an item already marked owned, and keeps the first preorder when moved again', () => {
    const { db, ctx, caboose, order } = preorder();
    changeItemStatus(db, ctx, caboose.id, { to: 'owned', version: 1 });
    const first = createOrder(db, ctx, { orderedOn: '2026-12-03', currency: 'USD', status: 'open', lines: [] });
    billItems(db, ctx, { items: [{ itemId: caboose.id }], target: { kind: 'existing', orderId: first.id } });
    const second = createOrder(db, ctx, { orderedOn: '2026-12-04', currency: 'USD', status: 'open', lines: [] });
    // `first` is open, so the line can move on again.
    const billed = billItems(db, ctx, {
      items: [{ itemId: caboose.id }],
      target: { kind: 'existing', orderId: second.id },
    });
    expect(billed.lines[0]?.fromOrder?.id).toBe(order.id);
  });
});

describe('what billing refuses', () => {
  it('refuses sold items, finished orders, and items on no order without a price', () => {
    const { db, ctx } = preorder();
    const target = { kind: 'new' as const, orderedOn: '2026-12-03' };

    const sold = createItem(db, ctx, { category: 'rolling_stock' });
    changeItemStatus(db, ctx, sold.id, { to: 'sold', version: 1 });
    expect(errorOf(() => billItems(db, ctx, { items: [{ itemId: sold.id }], target }))).toBe(
      'orders.billItemNotPreorder',
    );

    const done = createItem(db, ctx, { category: 'rolling_stock' });
    createOrder(db, ctx, {
      orderedOn: '2026-01-01',
      currency: 'USD',
      status: 'complete',
      totalMinor: 500,
      subtotalMinor: 500,
      lines: [{ kind: 'item', itemId: done.id, unitPriceMinor: 500 }],
    });
    expect(errorOf(() => billItems(db, ctx, { items: [{ itemId: done.id }], target }))).toBe(
      'orders.billSourceNotOpen',
    );

    const loose = createItem(db, ctx, { category: 'rolling_stock', status: 'preordered' });
    expect(errorOf(() => billItems(db, ctx, { items: [{ itemId: loose.id }], target }))).toBe('orders.billNeedsPrice');
    const billed = billItems(db, ctx, { items: [{ itemId: loose.id, priceMinor: 1500 }], target });
    expect(billed).toMatchObject({ totalMinor: 1500, currency: 'USD' });
  });
});

describe('order page figures for preorders', () => {
  it('shows what was paid and what is still owed on each line', () => {
    const { db, ctx, loco1, loco2, caboose, order } = preorder();
    const view = getOrder(db, ctx.collectionId, order.id);
    const byItem = (id: string) => view.lines.find((l) => l.itemId === id);
    expect(byItem(loco1.id)).toMatchObject({ paidMinor: 5000, balanceDueMinor: 15000, itemStatus: 'preordered' });
    expect(byItem(loco2.id)).toMatchObject({ paidMinor: 0, balanceDueMinor: 20000 });
    expect(byItem(caboose.id)).toMatchObject({ paidMinor: 1000, balanceDueMinor: 1999 });
  });
});

describe('entering the order that billed a preorder', () => {
  it('a new order with the preordered item takes its line, deposit and link', () => {
    const { db, ctx, caboose, loco1, order } = preorder();
    // Trainworld 001701288 as the receipt shows it: the caboose at 29.99 plus its own shipping and tax.
    const billed = createOrder(db, ctx, {
      orderedOn: '2026-08-28',
      currency: 'USD',
      status: 'complete',
      orderNumber: '001701288',
      shippingMinor: 927,
      taxMinor: 249,
      totalMinor: 4175,
      lines: [{ kind: 'item', itemId: caboose.id, unitPriceMinor: 2999 }],
    });
    expect(billed.totalMinor).toBe(4175);
    expect(billed.warnings).toEqual([]);
    expect(billed.lines).toHaveLength(1);
    expect(billed.lines[0]).toMatchObject({
      itemId: caboose.id,
      lineTotalMinor: 2999,
      fromOrder: { id: order.id, orderNumber: '001313548' },
    });
    expect(billed.payments.map((p) => [p.kind, p.amountMinor])).toEqual([['deposit', 1000]]);
    expect(itemCost(db, ctx.collectionId, caboose.id).totalMinor).toBe(4175);

    const pre = getOrder(db, ctx.collectionId, order.id);
    expect(pre.lines.map((l) => l.itemId)).not.toContain(caboose.id);
    expect(pre.totalMinor).toBe(40000);
    expect(pre.billedElsewhere.map((b) => b.orderId)).toEqual([billed.id]);
    expect(itemCost(db, ctx.collectionId, loco1.id).totalMinor).toBe(20000);
  });

  it('adding the preordered item to an order already entered moves it too', () => {
    const { db, ctx, caboose, order } = preorder();
    const other = createOrder(db, ctx, {
      orderedOn: '2026-08-28',
      currency: 'USD',
      status: 'open',
      orderNumber: '001701288',
      shippingMinor: 927,
      taxMinor: 249,
      totalMinor: 1176,
      lines: [],
    });
    const next = updateOrder(db, ctx, other.id, {
      version: other.version,
      totalMinor: 4175,
      lines: [{ kind: 'item', itemId: caboose.id, unitPriceMinor: 3199 }],
    });
    expect(next.lines[0]).toMatchObject({ itemId: caboose.id, lineTotalMinor: 3199 });
    expect(next.lines[0]?.fromOrder?.id).toBe(order.id);
  });

  it('still refuses an item bought on another complete order', () => {
    const { db, ctx } = preorder();
    const car = createItem(db, ctx, { category: 'rolling_stock', status: 'owned' });
    createOrder(db, ctx, {
      orderedOn: '2026-01-01',
      currency: 'USD',
      status: 'complete',
      lines: [{ kind: 'item', itemId: car.id, unitPriceMinor: 1000 }],
    });
    expect(
      errorOf(() =>
        createOrder(db, ctx, {
          orderedOn: '2026-02-01',
          currency: 'USD',
          lines: [{ kind: 'item', itemId: car.id, unitPriceMinor: 1000 }],
        }),
      ),
    ).toBe('orders.itemOnAnother');
  });
});

/** A Midwest-style preorder: a locomotive and a set, a coupon off the deposit for the whole order. */
function couponPreorder() {
  const s = setup();
  const loco = createItem(s.db, s.ctx, { category: 'locomotive', status: 'preordered' });
  const set = createItem(s.db, s.ctx, { category: 'rolling_stock', status: 'preordered' });
  let order = createOrder(s.db, s.ctx, {
    orderedOn: '2026-12-04',
    currency: 'USD',
    status: 'open',
    orderNumber: '669050',
    allocationMethod: 'by_price',
    discountMinor: 1400,
    totalMinor: 64898,
    lines: [
      { kind: 'item', itemId: loco.id, unitPriceMinor: 39779 },
      { kind: 'item', itemId: set.id, unitPriceMinor: 26519 },
    ],
  });
  order = addPayment(s.db, s.ctx, order.id, { kind: 'deposit', paidOn: '2026-12-04', amountMinor: 1915 });
  return { ...s, loco, set, order };
}

describe('a discount on the preorder order follows the items billed elsewhere', () => {
  it('each item takes its share of the coupon to its own billing order', () => {
    const { db, ctx, loco, set, order } = couponPreorder();
    const locoShare = getOrder(db, ctx.collectionId, order.id).lines.find((l) => l.itemId === loco.id)
      ?.allocDiscountMinor as number;
    expect(locoShare).toBe(840);
    expect(itemCost(db, ctx.collectionId, loco.id).totalMinor).toBe(39779 - 840);

    const first = billItems(db, ctx, {
      items: [{ itemId: loco.id }],
      target: { kind: 'new', orderNumber: '671200', orderedOn: '2027-03-01' },
    });
    // The coupon share is folded into the moved line, not added to the order's discount (#8).
    expect(first).toMatchObject({ discountMinor: 0, totalMinor: 39779 - 840 });
    expect(first.lines.map((l) => l.lineTotalMinor)).toEqual([39779 - 840]);
    expect(first.warnings).toEqual([]);
    let pre = getOrder(db, ctx.collectionId, order.id);
    expect(pre).toMatchObject({ discountMinor: 560, totalMinor: 26519 - 560 });
    expect(pre.warnings).toEqual([]);
    // Neither item's cost changed: the set no longer takes the whole coupon.
    expect(itemCost(db, ctx.collectionId, loco.id).totalMinor).toBe(39779 - 840);
    expect(itemCost(db, ctx.collectionId, set.id).totalMinor).toBe(26519 - 560);

    // The last item off the preorder takes the rest, and the deposit for the whole order.
    const second = billItems(db, ctx, {
      items: [{ itemId: set.id }],
      target: { kind: 'new', orderNumber: '673400', orderedOn: '2027-05-01', shippingMinor: 995 },
    });
    expect(second).toMatchObject({ discountMinor: 0, shippingMinor: 995, totalMinor: 26519 - 560 + 995 });
    expect(second.lines.map((l) => l.lineTotalMinor)).toEqual([26519 - 560]);
    expect(second.payments.map((p) => [p.kind, p.amountMinor])).toEqual([['deposit', 1915]]);
    pre = getOrder(db, ctx.collectionId, order.id);
    expect(pre).toMatchObject({ discountMinor: 0, totalMinor: 0, status: 'complete' });
    expect(itemCost(db, ctx.collectionId, set.id).totalMinor).toBe(26519 - 560 + 995);
    expect(itemCost(db, ctx.collectionId, loco.id).totalMinor).toBe(39779 - 840);
  });

  it('also when the billing order is entered from its receipt', () => {
    const { db, ctx, loco, set, order } = couponPreorder();
    // The shop's invoice for the locomotive knows nothing of the coupon.
    const billed = createOrder(db, ctx, {
      orderedOn: '2027-03-01',
      currency: 'USD',
      status: 'complete',
      orderNumber: '671200',
      totalMinor: 39779,
      lines: [{ kind: 'item', itemId: loco.id, unitPriceMinor: 39779 }],
    });
    expect(billed).toMatchObject({ discountMinor: 0, totalMinor: 39779 - 840 });
    expect(billed.warnings).toEqual([]);
    expect(getOrder(db, ctx.collectionId, order.id)).toMatchObject({ discountMinor: 560, totalMinor: 26519 - 560 });
    expect(itemCost(db, ctx.collectionId, set.id).totalMinor).toBe(26519 - 560);
  });
});
