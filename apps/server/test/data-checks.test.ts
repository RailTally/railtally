import { addPayment, createItem, createOrder, createReference } from '@railtally/core';
import { items, products } from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { closeAll, setup } from '../../../packages/core/test/helpers.ts';
import { checkCollection, dataCheckReport } from '../src/data-checks.ts';

afterEach(closeAll);

const titles = (t: ReturnType<typeof setup>) => checkCollection(t.db, t.collectionId).map((f) => f.title);

function product(t: ReturnType<typeof setup>, name: string) {
  return t.db
    .insert(products)
    .values({ collectionId: t.collectionId, category: 'rolling_stock', name, catalogNumberRaw: '50006955' })
    .returning()
    .get();
}

function order(t: ReturnType<typeof setup>, retailerId: string, number: string, itemId: string, total = 1000) {
  return createOrder(t.db, t.ctx, {
    orderedOn: '2026-06-01',
    currency: 'USD',
    status: 'open',
    retailerId,
    orderNumber: number,
    totalMinor: total,
    lines: [{ kind: 'item', itemId, unitPriceMinor: 1000 }],
  });
}

describe('preview data checks', () => {
  it('finds nothing in a tidy collection', () => {
    const t = setup();
    const shop = createReference(t.db, t.ctx, 'retailer', { name: 'Trainworld', kind: 'online' });
    const a = createItem(t.db, t.ctx, { category: 'locomotive', status: 'preordered' });
    order(t, shop.id, '001', a.id);
    expect(titles(t)).toEqual([]);
    expect(dataCheckReport(t.db)).toBe('Nothing odd found in this data.\n');
  });

  it('flags one seller order number on two open orders, written differently', () => {
    const t = setup();
    const shop = createReference(t.db, t.ctx, 'retailer', { name: 'Trainworld', kind: 'online' });
    order(t, shop.id, 'TW-001', createItem(t.db, t.ctx, { category: 'locomotive', status: 'preordered' }).id);
    order(t, shop.id, 'tw 001', createItem(t.db, t.ctx, { category: 'rolling_stock', status: 'preordered' }).id);
    const [f] = checkCollection(t.db, t.collectionId);
    expect(f).toMatchObject({ title: 'Same seller and order number on more than one open order', count: 1 });
    expect(f?.examples[0]).toMatch(/^Trainworld #(TW-001|tw 001): 2 open orders$/);
  });

  it('flags a preorder on no order, and an owned and a preordered copy of one car', () => {
    const t = setup();
    const p = product(t, 'Pulpwood Flatcar');
    createItem(t.db, t.ctx, { category: 'rolling_stock', status: 'owned', productId: p.id, currentRoadNumber: '8052' });
    createItem(t.db, t.ctx, {
      category: 'rolling_stock',
      status: 'preordered',
      productId: p.id,
      currentRoadNumber: '8052',
    });
    expect(titles(t)).toEqual([
      'Preorders that are on no order (no seller, nothing owed)',
      'Same model and road number with different statuses',
    ]);
    expect(checkCollection(t.db, t.collectionId)[1]?.examples).toEqual([
      'Pulpwood Flatcar (50006955) #8052: owned and preordered',
    ]);
  });

  it('leaves a pack of identical cars with one status alone', () => {
    const t = setup();
    const p = product(t, 'Hopper');
    for (let i = 0; i < 3; i++) {
      createItem(t.db, t.ctx, { category: 'rolling_stock', status: 'owned', productId: p.id, currentRoadNumber: '1' });
    }
    expect(titles(t)).toEqual([]);
  });

  it('flags totals that disagree with the lines, overpaid orders and trashed items on live orders', () => {
    const t = setup();
    const shop = createReference(t.db, t.ctx, 'retailer', { name: 'Midwest', kind: 'online' });
    const a = createItem(t.db, t.ctx, { category: 'locomotive', status: 'preordered' });
    const b = createItem(t.db, t.ctx, { category: 'locomotive', status: 'preordered' });
    order(t, shop.id, '1', a.id, 1500);
    const paid = order(t, shop.id, '2', b.id);
    addPayment(t.db, t.ctx, paid.id, { kind: 'payment', paidOn: '2026-06-02', amountMinor: 1200 });
    t.db.update(items).set({ deletedAt: 1 }).where(eq(items.id, b.id)).run();
    expect(titles(t)).toEqual([
      "Orders whose total doesn't match their lines",
      'Orders paid more than their total',
      'Orders listing an item that is in the trash',
    ]);
    expect(dataCheckReport(t.db)).toContain('Midwest #1: total 15.00 USD, lines say 10.00 USD');
  });
});
