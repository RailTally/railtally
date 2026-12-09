// Preorder rows join an open order with the same seller and order number (2026-12-08): a
// workbook with locos and rolling stock on separate sheets, imported one sheet at a time, made
// two orders with one number. Undo takes off exactly what the import added.
import { afterEach, describe, expect, it } from 'vitest';
import {
  addPayment,
  applyImport,
  deleteOrder,
  getOrder,
  listItems,
  listOrders,
  planImport,
  previewUndoImport,
  undoImport,
} from '../src/index.ts';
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

  it('undo moves the total back only if the import moved it (Codex review of 1455d33)', () => {
    const t = setup();
    importSheet(t, 'locomotive', [['Atlas', 'GP38-2', 80, 'Trainworld', 'T-9', 0]]);
    const id = live(t)[0]?.id ?? '';
    // The total says $100 for $80 of lines (no subtotal): it doesn't add up.
    t.db.$client.prepare('update orders set total_minor = 10000, subtotal_minor = 0 where id = ?').run(id);
    const second = importSheet(t, 'rolling_stock', [['Atlas', 'Boxcar', 20, 'Trainworld', 'T-9', 0]]);
    expect(getOrder(t.db, t.collectionId, id).totalMinor).toBe(10000); // left alone, now adds up
    undoImport(t.db, t.ctx, second.id);
    const back = getOrder(t.db, t.collectionId, id);
    expect(back.lines).toHaveLength(1);
    expect(back.totalMinor).toBe(10000);
  });

  it('keeps an imported item that got a payment of its own since, with that payment', () => {
    const t = setup();
    importSheet(t, 'locomotive', [['Rapido', 'F59PH', 200, 'Midwest', 'M-1', 0]]);
    const second = importSheet(t, 'rolling_stock', [['Rapido', 'Bilevel set', 240, 'Midwest', 'M-1', 10]]);
    const order = getOrder(t.db, t.collectionId, live(t)[0]?.id ?? '');
    const bilevel = order.lines.find((l) => l.unitPriceMinor === 24000);
    addPayment(t.db, t.ctx, order.id, {
      kind: 'balance',
      paidOn: '2026-12-08',
      amountMinor: 5000,
      orderLineId: bilevel?.id,
    });
    expect(previewUndoImport(t.db, t.collectionId, second.id).kept.map((k) => k.reason)).toContain(
      'A payment for it was recorded since.',
    );
    undoImport(t.db, t.ctx, second.id);
    const back = getOrder(t.db, t.collectionId, order.id);
    expect(back.lines).toHaveLength(2);
    expect(back.payments.filter((p) => p.orderLineId === bilevel?.id).map((p) => p.amountMinor)).toEqual(
      expect.arrayContaining([5000]),
    );
    expect(back.totalMinor).toBe(44000);
  });

  it('order numbers match with punctuation, spaces and capitals aside, and the preview counts the join', () => {
    const t = setup();
    importSheet(t, 'locomotive', [['Atlas', 'GP38-2', 120, 'Trainworld', 'TW-001', 0]]);
    const rows = [
      header,
      ['Atlas', 'Boxcar', 30, 'Trainworld', 'tw 001', 0],
      ['Atlas', 'Hopper', 25, 'Trainworld', 'TW001', 0],
    ];
    const plan = planImport(t.db, t.collectionId, { name: 'rolling_stock', rows } as never, mapping('rolling_stock'));
    expect(plan.counts).toMatchObject({ orders: 0, joinedOrders: 1 });
    importSheet(t, 'rolling_stock', rows.slice(1));
    expect(live(t)).toHaveLength(1);
    expect(getOrder(t.db, t.collectionId, live(t)[0]?.id ?? '').lines).toHaveLength(3);
  });

  it('keeps the item, line and deposit when the joined order went to the trash since (Antigravity review)', () => {
    const t = setup();
    importSheet(t, 'locomotive', [['Rapido', 'F59PH', 200, 'Midwest', 'M-2', 0]]);
    const second = importSheet(t, 'rolling_stock', [['Rapido', 'Bilevel set', 240, 'Midwest', 'M-2', 10]]);
    const id = live(t)[0]?.id ?? '';
    deleteOrder(t.db, t.ctx, id);
    expect(previewUndoImport(t.db, t.collectionId, second.id).kept.map((k) => k.reason)).toContain(
      "It's on your order #M-2.",
    );
    undoImport(t.db, t.ctx, second.id);
    const back = getOrder(t.db, t.collectionId, id);
    expect(back.lines).toHaveLength(2);
    expect(back.payments.map((p) => p.amountMinor)).toEqual([1000]);
  });

  it('undo leaves a total typed since, and a deposit moved to another item (Codex review of 9c1fa50)', () => {
    const t = setup();
    importSheet(t, 'locomotive', [['Rapido', 'F59PH', 100, 'Midwest', 'M-3', 0]]);
    const second = importSheet(t, 'rolling_stock', [['Rapido', 'Bilevel set', 20, 'Midwest', 'M-3', 5]]);
    const order = getOrder(t.db, t.collectionId, live(t)[0]?.id ?? '');
    expect(order.totalMinor).toBe(12000);
    const loco = order.lines.find((l) => l.unitPriceMinor === 10000);
    const deposit = order.payments[0];
    // Since: the invoice total typed in, and the deposit moved onto the loco.
    t.db.$client.prepare('update orders set total_minor = 11500 where id = ?').run(order.id);
    t.db.$client.prepare('update payments set order_line_id = ? where id = ?').run(loco?.id, deposit?.id);
    undoImport(t.db, t.ctx, second.id);
    const back = getOrder(t.db, t.collectionId, order.id);
    expect(back.lines).toHaveLength(1);
    expect(back.totalMinor).toBe(11500);
    expect(back.payments.map((p) => [p.amountMinor, p.orderLineId])).toEqual([[500, loco?.id]]);
  });

  it('two imports on one order undo in any order, and a deposit moved between imported items keeps its new item', () => {
    const t = setup();
    importSheet(t, 'locomotive', [['Atlas', 'GP38-2', 100, 'Trainworld', 'T-5', 0]]);
    const a = importSheet(t, 'rolling_stock', [['Atlas', 'Boxcar', 20, 'Trainworld', 'T-5', 0]]);
    const b = importSheet(t, 'rolling_stock', [
      ['Atlas', 'Hopper', 30, 'Trainworld', 'T-5', 5],
      ['Atlas', 'Flatcar', 40, 'Trainworld', 'T-5', 0],
    ]);
    const id = live(t)[0]?.id ?? '';
    expect(getOrder(t.db, t.collectionId, id).totalMinor).toBe(19000);
    undoImport(t.db, t.ctx, a.id);
    expect(getOrder(t.db, t.collectionId, id).totalMinor).toBe(17000);

    // The hopper's deposit moved onto the flatcar: undoing b keeps the flatcar and its deposit.
    const order = getOrder(t.db, t.collectionId, id);
    const flat = order.lines.find((l) => l.unitPriceMinor === 4000);
    t.db.$client.prepare('update payments set order_line_id = ? where order_id = ?').run(flat?.id, id);
    undoImport(t.db, t.ctx, b.id);
    const back = getOrder(t.db, t.collectionId, id);
    expect(back.lines.map((l) => l.unitPriceMinor).sort()).toEqual([10000, 4000]);
    expect(back.totalMinor).toBe(14000);
    expect(back.payments.map((p) => [p.amountMinor, p.orderLineId])).toEqual([[500, flat?.id]]);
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
