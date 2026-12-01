import { afterEach, describe, expect, it } from 'vitest';
import {
  addModification,
  addValuation,
  CoreError,
  changeItemStatus,
  createItem,
  createOrder,
  createPack,
  createReference,
  currentValues,
  deleteOrder,
  deleteValuation,
  getItem,
  getItemSale,
  getOrder,
  lineProceeds,
  listOrderSummaries,
  listValuations,
  recordSale,
  restoreOrder,
  updateOrder,
  updateValuation,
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

describe('valuations', () => {
  it('keeps history; the current value per kind is the latest date', () => {
    const { db, ctx } = setup();
    const item = createItem(db, ctx, { category: 'locomotive', status: 'owned' });
    addValuation(db, ctx, item.id, { kind: 'replacement', amountMinor: 15000, asOfOn: '2025-01-10', source: 'msrp' });
    const newer = addValuation(db, ctx, item.id, {
      kind: 'replacement',
      amountMinor: 18995,
      asOfOn: '2026-11-01',
      source: 'retailer_price',
      sourceUrl: 'https://example.com/gp38',
    });
    addValuation(db, ctx, item.id, {
      kind: 'market',
      amountMinor: 14000,
      asOfOn: '2026-10-05',
      source: 'sold_listing',
    });
    expect(newer.currency).toBe('USD');
    expect(listValuations(db, ctx.collectionId, item.id).map((v) => v.amountMinor)).toEqual([18995, 14000, 15000]);
    const now = currentValues(db, ctx.collectionId, [item.id]).get(item.id);
    expect(now?.replacement?.amountMinor).toBe(18995);
    expect(now?.market?.amountMinor).toBe(14000);
    expect(now?.actual_cash).toBeUndefined();

    const edited = updateValuation(db, ctx, newer.id, { version: newer.version, amountMinor: 17995 });
    expect(edited.amountMinor).toBe(17995);
    deleteValuation(db, ctx, newer.id);
    expect(currentValues(db, ctx.collectionId, [item.id]).get(item.id)?.replacement?.amountMinor).toBe(15000);
  });

  it('rejects bad links and unknown items', () => {
    const { db, ctx } = setup();
    const item = createItem(db, ctx, { category: 'locomotive', status: 'owned' });
    expect(
      errorCode(() =>
        addValuation(db, ctx, item.id, {
          kind: 'market',
          amountMinor: 1,
          asOfOn: '2026-11-01',
          sourceUrl: 'javascript:alert(1)',
        }),
      ),
    ).toBe('validation_failed');
    expect(
      errorCode(() => addValuation(db, ctx, 'nope', { kind: 'market', amountMinor: 1, asOfOn: '2026-11-01' })),
    ).toBe('not_found');
  });
});

describe('sales', () => {
  function world() {
    const s = setup();
    const ebay = createReference(s.db, s.ctx, 'retailer', { name: 'eBay', kind: 'marketplace' });
    const a = createItem(s.db, s.ctx, { category: 'rolling_stock', status: 'owned' });
    const b = createItem(s.db, s.ctx, { category: 'rolling_stock', status: 'owned' });
    // Bought together for $60 (a $40, b $20).
    createOrder(s.db, s.ctx, {
      orderedOn: '2024-05-01',
      currency: 'USD',
      status: 'complete',
      totalMinor: 6000,
      lines: [
        { kind: 'item', itemId: a.id, unitPriceMinor: 4000 },
        { kind: 'item', itemId: b.id, unitPriceMinor: 2000 },
      ],
    });
    return { ...s, ebay, a, b };
  }

  it('splits cash in hand per line and scales to net received', () => {
    const lines = [
      {
        lineTotalMinor: 3000,
        allocDiscountMinor: 0,
        allocShippingMinor: 500,
        allocFeesMinor: 400,
        allocShippingCostMinor: 300,
      },
      {
        lineTotalMinor: 1000,
        allocDiscountMinor: 0,
        allocShippingMinor: 0,
        allocFeesMinor: 100,
        allocShippingCostMinor: 0,
      },
    ];
    expect(lineProceeds(lines, 3700)).toEqual([2800, 900]);
    expect(lineProceeds(lines, 3600).reduce((x, y) => x + y, 0)).toBe(3600);
  });

  it('records a sale: items sold, cash in hand and gain per item', () => {
    const { db, ctx, ebay, a, b } = world();
    const sale = recordSale(db, ctx, {
      retailerId: ebay.id,
      orderedOn: '2026-11-20',
      lines: [
        { itemId: a.id, priceMinor: 6000 },
        { itemId: b.id, priceMinor: 2000 },
      ],
      shippingMinor: 1200,
      feesMinor: 1100,
      shippingCostMinor: 900,
    });
    expect(sale.direction).toBe('sale');
    expect(sale.totalMinor).toBe(9200);
    expect(sale.netProceedsMinor).toBe(8000 + 1200 - 1100 - 900);
    const [la, lb] = sale.lines;
    expect((la?.proceedsMinor ?? 0) + (lb?.proceedsMinor ?? 0)).toBe(7200);
    expect(la?.gainMinor).toBe((la?.proceedsMinor ?? 0) - 4000);
    expect(lb?.gainMinor).toBe((lb?.proceedsMinor ?? 0) - 2000);
    expect(getItem(db, ctx.collectionId, a.id).status).toBe('sold');
    expect(getItemSale(db, ctx.collectionId, a.id)).toMatchObject({ buyerName: 'eBay', priceMinor: 6000 });
    const [row] = listOrderSummaries(db, ctx.collectionId, { direction: 'sale' });
    expect(row?.netProceedsMinor).toBe(7200);
  });

  it('selling one car out of a pack, then the rest, counts each part of the price once', () => {
    const { db, ctx } = setup();
    const { pack, children } = createPack(db, ctx, {
      category: 'rolling_stock',
      name: '3-pack',
      status: 'owned',
      children: [
        { category: 'rolling_stock', name: 'A' },
        { category: 'rolling_stock', name: 'B' },
        { category: 'rolling_stock', name: 'C' },
      ],
    });
    createOrder(db, ctx, {
      orderedOn: '2026-01-01',
      currency: 'USD',
      lines: [{ kind: 'item', itemId: pack.id, unitPriceMinor: 9000 }],
    });
    const one = recordSale(db, ctx, {
      orderedOn: '2026-02-01',
      lines: [{ itemId: children[0]?.id ?? '', priceMinor: 4000 }],
    });
    expect(one.lines[0]?.gainMinor).toBe(1000);
    // The other two cost 6000 of the 9000.
    const rest = recordSale(db, ctx, { orderedOn: '2026-03-01', lines: [{ itemId: pack.id, priceMinor: 7000 }] });
    expect(rest.lines[0]?.gainMinor).toBe(1000);
  });

  it("a pack's cost at sale ignores departed items' upgrades and counts those still in it (L2 review B1)", () => {
    const { db, ctx } = setup();
    const { pack, children } = createPack(db, ctx, {
      category: 'rolling_stock',
      name: '3-pack',
      status: 'owned',
      children: [
        { category: 'rolling_stock', name: 'A' },
        { category: 'rolling_stock', name: 'B' },
        { category: 'rolling_stock', name: 'C' },
      ],
    });
    const [a, b] = [children[0]?.id ?? '', children[1]?.id ?? ''];
    createOrder(db, ctx, {
      orderedOn: '2026-01-01',
      currency: 'USD',
      lines: [{ kind: 'item', itemId: pack.id, unitPriceMinor: 9000 }],
    });
    // A gets a 120.00 decoder and is sold on its own; B gets 10.00 of weathering and stays.
    addModification(db, ctx, [a], { kind: 'dcc_install', cost: { amountMinor: 12000, currency: 'USD' } });
    addModification(db, ctx, [b], { kind: 'weathering', cost: { amountMinor: 1000, currency: 'USD' } });
    const one = recordSale(db, ctx, { orderedOn: '2026-02-01', lines: [{ itemId: a, priceMinor: 5000 }] });
    expect(one.lines[0]?.gainMinor).toBe(5000 - 3000 - 12000);
    // The rest cost 9000 - 3000 (A's share) + 1000 (B's weathering): never negative.
    const rest = recordSale(db, ctx, { orderedOn: '2026-03-01', lines: [{ itemId: pack.id, priceMinor: 7000 }] });
    expect(rest.lines[0]?.gainMinor).toBe(7000 - 7000);
  });

  it('gain is unknown when the item has no known cost', () => {
    const { db, ctx } = world();
    const gift = createItem(db, ctx, { category: 'rolling_stock', status: 'owned' });
    const sale = recordSale(db, ctx, { orderedOn: '2026-11-20', lines: [{ itemId: gift.id, priceMinor: 1500 }] });
    expect(sale.lines[0]?.gainMinor).toBeNull();
  });

  it('deleting a sale puts items back to owned; restoring sells them again', () => {
    const { db, ctx, a } = world();
    const sale = recordSale(db, ctx, { orderedOn: '2026-11-20', lines: [{ itemId: a.id, priceMinor: 5000 }] });
    deleteOrder(db, ctx, sale.id);
    expect(getItem(db, ctx.collectionId, a.id).status).toBe('owned');
    restoreOrder(db, ctx, sale.id);
    expect(getItem(db, ctx.collectionId, a.id).status).toBe('sold');
    expect(getOrder(db, ctx.collectionId, sale.id).deletedAt).toBeNull();
  });

  it("a recorded sale's items can't be changed by editing it; prices can (L2 review B3)", () => {
    const { db, ctx, a, b } = world();
    const sale = recordSale(db, ctx, { orderedOn: '2026-11-20', lines: [{ itemId: a.id, priceMinor: 5000 }] });
    const line = sale.lines[0];
    const add = () =>
      updateOrder(db, ctx, sale.id, {
        version: sale.version,
        lines: [
          { id: line?.id, kind: 'item', itemId: a.id, unitPriceMinor: 5000 },
          { kind: 'item', itemId: b.id, unitPriceMinor: 1000 },
        ],
      });
    expect(errorCode(add)).toBe('validation_failed');
    expect(errorCode(() => updateOrder(db, ctx, sale.id, { version: sale.version, lines: [] }))).toBe(
      'validation_failed',
    );
    expect(getItem(db, ctx.collectionId, b.id).status).toBe('owned');
    const repriced = updateOrder(db, ctx, sale.id, {
      version: sale.version,
      lines: [{ id: line?.id, kind: 'item', itemId: a.id, unitPriceMinor: 5500 }],
    });
    expect(repriced.lines[0]?.lineTotalMinor).toBe(5500);
  });

  it('cancelling a sale gives its items back; reopening sells them again (L2 review B3)', () => {
    const { db, ctx, a } = world();
    const sale = recordSale(db, ctx, { orderedOn: '2026-11-20', lines: [{ itemId: a.id, priceMinor: 5000 }] });
    const cancelled = updateOrder(db, ctx, sale.id, { version: sale.version, status: 'cancelled' });
    expect(getItem(db, ctx.collectionId, a.id).status).toBe('owned');
    const reopened = updateOrder(db, ctx, sale.id, { version: cancelled.version, status: 'complete' });
    expect(getItem(db, ctx.collectionId, a.id).status).toBe('sold');
    // Cancelled again, it can go on a new sale; the old one can't reopen while it's there.
    const again = updateOrder(db, ctx, sale.id, { version: reopened.version, status: 'cancelled' });
    recordSale(db, ctx, { orderedOn: '2026-11-25', lines: [{ itemId: a.id, priceMinor: 4500 }] });
    expect(errorCode(() => updateOrder(db, ctx, sale.id, { version: again.version, status: 'complete' }))).toBe(
      'validation_failed',
    );
    // Deleting the cancelled sale leaves the item as the new sale has it.
    deleteOrder(db, ctx, sale.id);
    expect(getItem(db, ctx.collectionId, a.id).status).toBe('sold');
  });

  it("a sold item can't be made owned while a live sale lists it (L2 review B4)", () => {
    const { db, ctx, a } = world();
    recordSale(db, ctx, { orderedOn: '2026-11-20', lines: [{ itemId: a.id, priceMinor: 5000 }] });
    const sold = getItem(db, ctx.collectionId, a.id);
    expect(errorCode(() => changeItemStatus(db, ctx, a.id, { to: 'owned', version: sold.version }))).toBe(
      'validation_failed',
    );
    expect(getItem(db, ctx.collectionId, a.id).status).toBe('sold');
  });

  it('only owned items can be sold, and nothing changes on refusal', () => {
    const { db, ctx, a } = world();
    const wish = createItem(db, ctx, { category: 'rolling_stock', status: 'wishlist' });
    expect(
      errorCode(() =>
        recordSale(db, ctx, {
          orderedOn: '2026-11-20',
          lines: [
            { itemId: a.id, priceMinor: 1 },
            { itemId: wish.id, priceMinor: 1 },
          ],
        }),
      ),
    ).toBe('validation_failed');
    expect(getItem(db, ctx.collectionId, a.id).status).toBe('owned');
  });
});
