import { afterEach, describe, expect, it } from 'vitest';
import {
  addPayment,
  applyImport,
  createItem,
  createOrder,
  deleteOrder,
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
    // Kept for two reasons here (your own item, and a payment since); either is said.
    expect(result.kept.find((k) => k.type === 'order')?.reason).toMatch(/your own items|payment on it/);
    expect(getOrder(t.db, t.collectionId, order.id).deletedAt).toBeNull();
    // The order's imported items stay with it, so nothing on it points at the trash.
    expect(listItems(t.db, t.collectionId, { status: ['preordered'] })).toHaveLength(3);
  });

  it('keeps an imported preorder order paid on since, with its items; one only the import paid goes (Codex adversarial review 2026-12-09, batch 4)', () => {
    const preorders = {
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
      ['Kato', 'ES44AC', 240, 'MW-1', 25],
    ];
    const orderOf = (t: ReturnType<typeof setup>) =>
      (t.db.$client.prepare('select order_id as o from order_lines limit 1').get() as { o: string }).o;

    // Only the import's own deposits: undo removes the order and its items.
    const a = setup();
    const first = applyImport(a.db, a.ctx, { sheet: { name: 'Pre', rows }, mapping: preorders, sourceKind: 'csv' });
    const orderA = orderOf(a);
    expect(previewUndoImport(a.db, a.collectionId, first.batch.id).kept).toEqual([]);
    undoImport(a.db, a.ctx, first.batch.id);
    expect(listOrders(a.db, a.collectionId).map((o) => o.id)).not.toContain(orderA);

    // A balance paid since: the order and both items stay, and the preview says why.
    const b = setup();
    const second = applyImport(b.db, b.ctx, { sheet: { name: 'Pre', rows }, mapping: preorders, sourceKind: 'csv' });
    const orderB = orderOf(b);
    addPayment(b.db, b.ctx, orderB, { kind: 'balance', paidOn: '2027-01-15', amountMinor: 20000 });
    const kept = previewUndoImport(b.db, b.collectionId, second.batch.id).kept;
    expect(kept.find((k) => k.type === 'order')?.reason).toMatch(/payment on it/);
    undoImport(b.db, b.ctx, second.batch.id);
    expect(getOrder(b.db, b.collectionId, orderB).deletedAt).toBeNull();
    expect(listItems(b.db, b.collectionId, { status: ['preordered'] })).toHaveLength(2);
    expect(getOrder(b.db, b.collectionId, orderB).payments).toHaveLength(3);

    // Paid since, but the order is in the trash already: it holds nothing back (Antigravity
    // review of 592bffc).
    const c = setup();
    const third = applyImport(c.db, c.ctx, { sheet: { name: 'Pre', rows }, mapping: preorders, sourceKind: 'csv' });
    const orderC = orderOf(c);
    addPayment(c.db, c.ctx, orderC, { kind: 'balance', paidOn: '2027-01-15', amountMinor: 20000 });
    deleteOrder(c.db, c.ctx, orderC);
    expect(previewUndoImport(c.db, c.collectionId, third.batch.id).kept.filter((k) => k.type === 'order')).toEqual([]);
  });

  it('an import from before payments were recorded: its own deposits count by time, a later payment keeps the order', () => {
    const t = setup();
    const mapping = {
      headerRow: 1,
      firstColumn: 'A',
      lastColumn: 'D',
      defaults: { category: 'locomotive', status: 'preordered' },
      columns: {
        A: { field: 'productName' },
        B: { field: 'cost' },
        C: { field: 'orderNumber' },
        D: { field: 'deposit' },
      },
    };
    const rows = [
      ['Model', 'Cost', 'Order', 'Deposit'],
      ['GP9', 100, 'X-1', 10],
    ];
    const { batch } = applyImport(t.db, t.ctx, { sheet: { name: 'Pre', rows }, mapping, sourceKind: 'csv' });
    // Made as an older version would have: no payment rows, no marker.
    t.db.$client.prepare("delete from import_batch_rows where batch_id = ? and target_type = 'payment'").run(batch.id);
    t.db.$client
      .prepare("update import_batches set summary = json_remove(summary, '$.paymentsRecorded') where id = ?")
      .run(batch.id);
    const order = (t.db.$client.prepare('select order_id as o from order_lines limit 1').get() as { o: string }).o;
    expect(previewUndoImport(t.db, t.collectionId, batch.id).kept).toEqual([]);
    // Before 0.5.4 the deposit was a whole-order payment (no line): still the import's own
    // (Codex review of 26d41f2).
    t.db.$client.prepare("update payments set order_line_id = null where kind = 'deposit'").run();
    expect(previewUndoImport(t.db, t.collectionId, batch.id).kept).toEqual([]);
    // One of each kind can't both be the import's: a whole-order deposit added seconds after a
    // line deposit keeps the order (Codex review of ebd5494).
    const line = (t.db.$client.prepare('select id from order_lines limit 1').get() as { id: string }).id;
    t.db.$client.prepare("update payments set order_line_id = ? where kind = 'deposit'").run(line);
    addPayment(t.db, t.ctx, order, { kind: 'deposit', paidOn: '2027-01-02', amountMinor: 500 });
    expect(previewUndoImport(t.db, t.collectionId, batch.id).kept.find((k) => k.type === 'order')?.reason).toMatch(
      /payment on it/,
    );
    t.db.$client.prepare('delete from payments where amount_minor = 500').run();
    // A balance recorded seconds later still keeps it: only a deposit like the import's counts
    // as the import's own (Codex adversarial review of 592bffc).
    addPayment(t.db, t.ctx, order, { kind: 'balance', paidOn: '2027-01-15', amountMinor: 9000 });
    expect(previewUndoImport(t.db, t.collectionId, batch.id).kept.find((k) => k.type === 'order')?.reason).toMatch(
      /payment on it/,
    );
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
