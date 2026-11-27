import { afterEach, describe, expect, it } from 'vitest';
import {
  addValuation,
  createItem,
  createOrder,
  createProduct,
  createReference,
  insuranceReport,
  recordTrackMovement,
  setItemPrice,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function world() {
  const t = setup();
  const loco = createItem(t.db, t.ctx, {
    category: 'locomotive',
    name: 'GP38-2',
    status: 'owned',
    serialNumber: 'SN-1',
  });
  const car = createItem(t.db, t.ctx, { category: 'rolling_stock', name: 'PS-1 boxcar', status: 'owned' });
  const mystery = createItem(t.db, t.ctx, { category: 'rolling_stock', name: 'Old hopper', status: 'owned' });
  const pre = createItem(t.db, t.ctx, { category: 'locomotive', name: 'SD40-2', status: 'preordered' });
  return { ...t, loco, car, mystery, pre };
}

describe('insurance report', () => {
  it('uses the valuation when there is one, else the cost, else no value', () => {
    const { db, ctx, collectionId, loco, car, mystery } = world();
    addValuation(db, ctx, loco.id, { kind: 'replacement', amountMinor: 25000, asOfOn: '2026-11-01', source: 'msrp' });
    setItemPrice(db, ctx, car.id, { amountMinor: 3000, currency: 'USD' });

    const r = insuranceReport(db, collectionId, {});
    expect(r.kinds).toEqual(['replacement']);
    expect(r.rows.map((x) => x.description).sort()).toEqual(['GP38-2', 'Old hopper', 'PS-1 boxcar']);
    const by = Object.fromEntries(r.rows.map((x) => [x.itemId, x.values.replacement]));
    expect(by[loco.id]).toMatchObject({ amountMinor: 25000, basis: 'valuation', source: 'msrp' });
    expect(by[car.id]).toMatchObject({ amountMinor: 3000, basis: 'cost' });
    expect(by[mystery.id]).toMatchObject({ amountMinor: null, basis: 'none' });
    expect(r.totals.byKind.replacement).toEqual({ totalMinor: 28000, valued: 1, atCost: 1, none: 1 });
    expect(r.byCategory.rolling_stock?.byKind.replacement?.totalMinor).toBe(3000);
    expect(r.rows.find((x) => x.itemId === loco.id)?.serialNumber).toBe('SN-1');
  });

  it('shows both kinds side by side, each falling back on its own', () => {
    const { db, ctx, collectionId, loco } = world();
    setItemPrice(db, ctx, loco.id, { amountMinor: 18000, currency: 'USD' });
    addValuation(db, ctx, loco.id, { kind: 'actual_cash', amountMinor: 15000, asOfOn: '2026-11-01', source: 'manual' });
    const row = insuranceReport(db, collectionId, { values: 'both' }).rows.find((x) => x.itemId === loco.id);
    expect(row?.values.replacement).toMatchObject({ amountMinor: 18000, basis: 'cost' });
    expect(row?.values.actual_cash).toMatchObject({ amountMinor: 15000, basis: 'valuation' });
  });

  it('leaves preorders out unless asked, filters by category, and numbers the rows', () => {
    const { db, collectionId, pre } = world();
    expect(insuranceReport(db, collectionId, {}).rows.some((x) => x.itemId === pre.id)).toBe(false);
    expect(insuranceReport(db, collectionId, { includePreordered: true }).rows.some((x) => x.itemId === pre.id)).toBe(
      true,
    );
    const locos = insuranceReport(db, collectionId, { category: 'locomotive' });
    expect(locos.rows.map((x) => x.category)).toEqual(['locomotive']);
    expect(locos.rows.map((x) => x.number)).toEqual([1]);
  });

  it("links each item to its order, listing the order's receipts once", () => {
    const { db, ctx, collectionId, car, mystery } = world();
    const shop = createReference(db, ctx, 'retailer', { name: 'Hobby Shop', kind: 'store' });
    const order = createOrder(db, ctx, {
      orderedOn: '2026-10-01',
      currency: 'USD',
      retailerId: shop.id,
      orderNumber: 'A-1',
      totalMinor: 5000,
      lines: [
        { kind: 'item', itemId: car.id, unitPriceMinor: 2500 },
        { kind: 'item', itemId: mystery.id, unitPriceMinor: 2500 },
      ],
    });
    const r = insuranceReport(db, collectionId, {});
    expect(r.rows.filter((x) => x.orderId === order.id)).toHaveLength(2);
    // No files attached yet, so no receipts entry for it.
    expect(r.orders).toEqual([]);
    expect(r.totals.byKind.replacement?.atCost).toBe(2);
  });

  it('leaves out track lots with no pieces left', () => {
    const t = setup();
    const { product } = createProduct(t.db, t.ctx, { category: 'track', name: 'Straight', piecesPerPack: 4 });
    const full = createItem(t.db, t.ctx, { productId: product.id, trackingMode: 'lot', status: 'owned' });
    recordTrackMovement(t.db, t.ctx, full.id, {
      occurredOn: '2026-11-01',
      to: { bucket: 'loose' },
      pieces: 6,
      reason: 'purchase',
    });
    const { product: curve } = createProduct(t.db, t.ctx, { category: 'track', name: 'Curve' });
    createItem(t.db, t.ctx, { productId: curve.id, trackingMode: 'lot', status: 'owned' });
    const r = insuranceReport(t.db, t.collectionId, { values: 'replacement' });
    expect(r.rows.map((x) => x.itemId)).toEqual([full.id]);
  });
});
