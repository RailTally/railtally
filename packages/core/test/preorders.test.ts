import { afterEach, describe, expect, it } from 'vitest';
import {
  addPayment,
  CoreError,
  createItem,
  createOrder,
  createReference,
  getItem,
  getOrder,
  isSlip,
  listItemSummaries,
  receiveItems,
  slipCounts,
  updateItem,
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

const month = (on: string) => ({ on, precision: 'month' as const });

describe('slips', () => {
  it('counts only moves to a later date', () => {
    expect(isSlip('2027-03-01', '2027-06-01')).toBe(true);
    expect(isSlip('2027-06-01', '2027-03-01')).toBe(false);
    expect(isSlip(null, '2027-03-01')).toBe(false);
    expect(isSlip('2027-03-01', null)).toBe(false);
  });

  it('reads the history from item events, and shows it in summaries', () => {
    const { db, ctx } = setup();
    let item = createItem(db, ctx, { category: 'locomotive', status: 'preordered', eta: month('2027-03-01') });
    item = updateItem(db, ctx, item.id, { version: item.version, eta: month('2027-06-01') });
    item = updateItem(db, ctx, item.id, { version: item.version, eta: month('2027-05-01') });
    item = updateItem(db, ctx, item.id, { version: item.version, eta: month('2027-09-01') });
    expect(slipCounts(db, ctx.collectionId, [item.id]).get(item.id)).toBe(2);
    const [row] = listItemSummaries(db, ctx.collectionId, { status: ['preordered'] });
    expect(row).toMatchObject({ slipCount: 2, etaOn: '2027-09-01', etaPrecision: 'month' });
  });
});

describe('receiving preorders', () => {
  function world() {
    const s = setup();
    const shop = createReference(s.db, s.ctx, 'retailer', { name: 'Hobby Shop', kind: 'store' });
    const shelf = createReference(s.db, s.ctx, 'location', { name: 'Shelf 2', kind: 'storage' });
    const a = createItem(s.db, s.ctx, { category: 'locomotive', status: 'preordered' });
    const b = createItem(s.db, s.ctx, { category: 'locomotive', status: 'preordered' });
    const order = createOrder(s.db, s.ctx, {
      orderedOn: '2026-06-01',
      currency: 'USD',
      status: 'open',
      retailerId: shop.id,
      totalMinor: 30000,
      lines: [
        { kind: 'item', itemId: a.id, unitPriceMinor: 15000 },
        { kind: 'item', itemId: b.id, unitPriceMinor: 15000 },
      ],
    });
    addPayment(s.db, s.ctx, order.id, { kind: 'deposit', paidOn: '2026-06-01', amountMinor: 5000 });
    return { ...s, shop, shelf, a, b, order };
  }

  it('summaries show the order and its balance', () => {
    const { db, ctx, a, order } = world();
    const row = listItemSummaries(db, ctx.collectionId).find((r) => r.id === a.id);
    expect(row?.purchase).toMatchObject({ orderId: order.id, retailerName: 'Hobby Shop', orderBalanceDueMinor: 25000 });
  });

  it('part of an order: items owned, order partly received, no payment', () => {
    const { db, ctx, a, b, order, shelf } = world();
    const res = receiveItems(db, ctx, {
      itemIds: [a.id],
      receivedOn: '2027-04-02',
      locationId: shelf.id,
      payBalance: true,
    });
    expect(res.orders).toEqual([{ orderId: order.id, status: 'partially_received', balancePaidMinor: 0 }]);
    const item = getItem(db, ctx.collectionId, a.id);
    expect(item).toMatchObject({
      status: 'owned',
      acquiredOn: '2027-04-02',
      acquiredPrecision: 'day',
      locationId: shelf.id,
    });
    expect(getItem(db, ctx.collectionId, b.id).status).toBe('preordered');
  });

  it('the rest of the order: complete, and the balance paid when asked', () => {
    const { db, ctx, a, b, order } = world();
    receiveItems(db, ctx, { itemIds: [a.id], receivedOn: '2027-04-02' });
    const res = receiveItems(db, ctx, { itemIds: [b.id], receivedOn: '2027-04-09', payBalance: true });
    expect(res.orders).toEqual([{ orderId: order.id, status: 'complete', balancePaidMinor: 25000 }]);
    const after = getOrder(db, ctx.collectionId, order.id);
    expect(after.balanceDueMinor).toBe(0);
    expect(after.payments.at(-1)).toMatchObject({ kind: 'balance', paidOn: '2027-04-09', amountMinor: 25000 });
  });

  it('without payBalance the balance stays owed', () => {
    const { db, ctx, a, b, order } = world();
    receiveItems(db, ctx, { itemIds: [a.id, b.id], receivedOn: '2027-04-02' });
    const after = getOrder(db, ctx.collectionId, order.id);
    expect(after.status).toBe('complete');
    expect(after.balanceDueMinor).toBe(25000);
  });

  it('refuses items that are not preordered, and changes nothing', () => {
    const { db, ctx, a } = world();
    const owned = createItem(db, ctx, { category: 'locomotive', status: 'owned' });
    expect(errorCode(() => receiveItems(db, ctx, { itemIds: [a.id, owned.id], receivedOn: '2027-04-02' }))).toBe(
      'validation_failed',
    );
    expect(getItem(db, ctx.collectionId, a.id).status).toBe('preordered');
  });
});
