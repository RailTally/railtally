// Preorder rows join an open order with the same seller and order number (2026-12-08): a
// workbook with locos and rolling stock on separate sheets, imported one sheet at a time, made
// two orders with one number. Undo takes off exactly what the import added.
import { afterEach, describe, expect, it } from 'vitest';
import { applyImport, getOrder, listItems, listOrders, undoImport } from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const mapping = (category: string) => ({
  headerRow: 1,
  firstColumn: 'A',
  lastColumn: 'F',
  defaults: { category, status: 'preordered' },
  columns: {
    A: { field: 'manufacturer' },
    B: { field: 'productName' },
    C: { field: 'cost' },
    D: { field: 'vendor' },
    E: { field: 'orderNumber' },
    F: { field: 'deposit' },
  },
});
const header = ['Maker', 'Model', 'Cost', 'Seller', 'Order', 'Deposit'];

function importSheet(t: ReturnType<typeof setup>, category: string, rows: unknown[][]) {
  return applyImport(t.db, t.ctx, {
    sheet: { name: category, rows: [header, ...rows] as never },
    mapping: mapping(category),
    sourceKind: 'csv',
  }).batch;
}

const live = (t: ReturnType<typeof setup>) => listOrders(t.db, t.collectionId).filter((o) => o.deletedAt === null);

describe('preorder rows and an order that already exists', () => {
  it('a second sheet joins the open order with the same seller and number, totals and deposits included', () => {
    const t = setup();
    importSheet(t, 'locomotive', [['Rapido', 'F59PH', 231.23, 'Midwest', '559687', 11.56]]);
    const second = importSheet(t, 'rolling_stock', [
      ['Rapido', 'Bilevel set', 239.8, 'midwest', ' 559687 ', 11.99],
      ['Atlas', 'Hopper', 30, 'Midwest', 'OTHER-1', 0],
    ]);
    const orders = live(t);
    expect(orders).toHaveLength(2);
    const joined = getOrder(t.db, t.collectionId, orders.find((o) => o.orderNumber === '559687')?.id ?? '');
    expect(joined.lines).toHaveLength(2);
    expect(joined.totalMinor).toBe(23123 + 23980);
    expect(joined.warnings.filter((w) => w.code.endsWith('_mismatch'))).toEqual([]);
    expect(joined.payments.map((p) => p.amountMinor).sort()).toEqual([1156, 1199]);
    expect(joined.balanceDueMinor).toBe(23123 + 23980 - 1156 - 1199);

    // Undoing the second sheet leaves the first order exactly as it was.
    undoImport(t.db, t.ctx, second.id);
    const back = getOrder(t.db, t.collectionId, joined.id);
    expect(back.deletedAt).toBeNull();
    expect(back.lines).toHaveLength(1);
    expect(back.totalMinor).toBe(23123);
    expect(back.payments.map((p) => p.amountMinor)).toEqual([1156]);
    expect(live(t)).toHaveLength(1);
    expect(listItems(t.db, t.collectionId)).toHaveLength(1);
  });

  it('another seller, a closed order or no order number makes its own order', () => {
    const t = setup();
    importSheet(t, 'locomotive', [
      ['Atlas', 'GP38-2', 120, 'Trainworld', 'A1', 0],
      ['Atlas', 'SD40-2', 140, 'Trainworld', '', 0],
    ]);
    const done = live(t).find((o) => o.orderNumber === 'A1');
    t.db.$client.prepare("update orders set status = 'complete' where id = ?").run(done?.id);
    importSheet(t, 'rolling_stock', [
      ['Atlas', 'Boxcar', 30, 'Trainworld', 'A1', 0], // the A1 order is complete
      ['Atlas', 'Flatcar', 25, 'Midwest', 'A1', 0], // another seller
      ['Atlas', 'Tank car', 35, 'Trainworld', '', 0], // no number: nothing ties it to the SD40-2
    ]);
    expect(live(t).map((o) => getOrder(t.db, t.collectionId, o.id).lines.length)).toEqual([1, 1, 1, 1, 1]);
  });
});
