import { afterEach, describe, expect, it } from 'vitest';
import {
  addPayment,
  applyImport,
  createItem,
  createOrder,
  getOrder,
  listItemSummaries,
  listItems,
  listOrders,
  listProducts,
  previewUndoImport,
  undoImport,
  updateOrder,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const owned = {
  headerRow: 1,
  firstColumn: 'A',
  lastColumn: 'C',
  defaults: { category: 'locomotive', status: 'owned' },
  columns: { A: { field: 'manufacturer' }, B: { field: 'productName' }, C: { field: 'cost' } },
};
const ownedRows = [
  ['Maker', 'Model', 'Cost'],
  ['Atlas', 'GP38-2', 120],
  ['Atlas', 'SD40-2', 140],
  ['Kato', 'C44-9W', 160],
];

describe('undoing an import keeps what was used since', () => {
  it('keeps an item on your own order and a catalog entry your own item uses, and says why', () => {
    const t = setup();
    const { batch } = applyImport(t.db, t.ctx, {
      sheet: { name: 'Locos', rows: ownedRows },
      mapping: owned,
      sourceKind: 'csv',
    });
    const byName = (n: string) => listItemSummaries(t.db, t.collectionId).find((i) => i.productName === n);
    const gp = byName('GP38-2');
    const sd = byName('SD40-2');
    // Since the import: the GP38-2 went on one of your own orders, and you added another SD40-2.
    createOrder(t.db, t.ctx, {
      orderedOn: '2026-11-01',
      currency: 'USD',
      lines: [{ kind: 'item', itemId: gp?.id ?? '', unitPriceMinor: 12000 }],
    });
    const mine = createItem(t.db, t.ctx, { productId: sd?.productId ?? '' });

    const preview = previewUndoImport(t.db, t.collectionId, batch.id).kept;
    expect(preview.map((k) => [k.type, k.name])).toEqual(
      expect.arrayContaining([
        ['item', 'GP38-2'],
        ['product', 'GP38-2'],
        ['product', 'SD40-2'],
      ]),
    );
    expect(preview.find((k) => k.type === 'item')?.reason).toMatch(/your order/);

    const result = undoImport(t.db, t.ctx, batch.id);
    expect(result.kept).toHaveLength(preview.length);
    const left = listItems(t.db, t.collectionId)
      .map((i) => i.id)
      .sort();
    expect(left).toEqual([gp?.id, mine.id].sort());
    expect(
      listProducts(t.db, t.collectionId)
        .map((p) => p.name)
        .sort(),
    ).toEqual(['GP38-2', 'SD40-2']);
  });

  it("keeps an imported preorder order you've added your own item to, with all its items", () => {
    const t = setup();
    const mapping = {
      headerRow: 1,
      firstColumn: 'A',
      lastColumn: 'E',
      defaults: { category: 'locomotive', status: 'preordered' },
      columns: {
        A: { field: 'manufacturer' },
        B: { field: 'productName' },
        C: { field: 'cost' },
        D: { field: 'orderNumber' },
        E: { field: 'deposit' },
      },
    };
    const rows = [
      ['Maker', 'Model', 'Cost', 'Order', 'Deposit'],
      ['Kato', 'SD70ACe', 250, 'MW-1', 25],
      ['Kato', 'ES44AC', 240, 'MW-1', 0],
    ];
    const { batch } = applyImport(t.db, t.ctx, { sheet: { name: 'Pre', rows }, mapping, sourceKind: 'csv' });
    const order = getOrder(
      t.db,
      t.collectionId,
      listItems(t.db, t.collectionId).length
        ? (() => {
            const any = listItems(t.db, t.collectionId)[0];
            return t.db.$client.prepare('select order_id as o from order_lines where item_id = ?').get(any?.id) as {
              o: string;
            };
          })().o
        : '',
    );
    const extra = createItem(t.db, t.ctx, { category: 'rolling_stock', name: 'Caboose', status: 'preordered' });
    updateOrder(t.db, t.ctx, order.id, {
      version: order.version,
      lines: [
        ...order.lines.map((l) => ({ id: l.id, kind: l.kind, itemId: l.itemId, unitPriceMinor: l.unitPriceMinor })),
        { kind: 'item', itemId: extra.id, unitPriceMinor: 4000 },
      ],
    });
    addPayment(t.db, t.ctx, order.id, { kind: 'balance', paidOn: '2027-01-15', amountMinor: 1000, reference: 'MW-2' });

    const result = undoImport(t.db, t.ctx, batch.id);
    expect(result.kept.find((k) => k.type === 'order')?.reason).toMatch(/your own items/);
    expect(getOrder(t.db, t.collectionId, order.id).deletedAt).toBeNull();
    // The order's imported items stay with it, so nothing on it points at the trash.
    expect(listItems(t.db, t.collectionId, { status: ['preordered'] })).toHaveLength(3);
  });

  it('still removes everything when nothing was used since', () => {
    const t = setup();
    const { batch } = applyImport(t.db, t.ctx, {
      sheet: { name: 'Locos', rows: ownedRows },
      mapping: owned,
      sourceKind: 'csv',
    });
    expect(previewUndoImport(t.db, t.collectionId, batch.id).kept).toEqual([]);
    expect(undoImport(t.db, t.ctx, batch.id).kept).toEqual([]);
    expect(listItems(t.db, t.collectionId)).toEqual([]);
    expect(listProducts(t.db, t.collectionId)).toEqual([]);
  });
});
