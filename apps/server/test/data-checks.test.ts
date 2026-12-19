import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addPayment, createItem, createOrder, createReference, registerAttachment } from '@railtally/core';
import { items, orderLines, orders, products } from '@railtally/db/schema';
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

  it('flags an item with a price paid and no date bought, unless it is on an order or has a date', () => {
    const t = setup();
    const shop = createReference(t.db, t.ctx, 'retailer', { name: 'Trainworld', kind: 'online' });
    const price = { amountMinor: 4500, currency: 'USD' };
    createItem(t.db, t.ctx, { category: 'rolling_stock', status: 'owned', name: 'Hopper', pricePaid: price });
    createItem(t.db, t.ctx, {
      category: 'rolling_stock',
      status: 'owned',
      name: 'Dated',
      pricePaid: price,
      acquired: { on: '2026-03-01', precision: 'day' },
    });
    createItem(t.db, t.ctx, { category: 'rolling_stock', status: 'wishlist', name: 'Wish', pricePaid: price });
    const onOrder = createItem(t.db, t.ctx, {
      category: 'locomotive',
      status: 'owned',
      name: 'Loco',
      pricePaid: price,
    });
    order(t, shop.id, '001', onOrder.id);
    const found = checkCollection(t.db, t.collectionId).filter((f) => f.title.startsWith('Items with a price paid'));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ count: 1, examples: ['Hopper'] });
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
      "Orders whose total or subtotal doesn't add up",
      'Orders paid more than their total',
      'Orders listing an item that is in the trash',
    ]);
    expect(dataCheckReport(t.db)).toContain('Midwest #1: total 15.00 USD, lines and charges say 10.00 USD');
  });

  it('shows amounts in each currency own decimals (Codex review)', () => {
    const t = setup();
    const shop = createReference(t.db, t.ctx, 'retailer', { name: 'Tokyo', kind: 'online' });
    const a = createItem(t.db, t.ctx, { category: 'locomotive', status: 'preordered' });
    createOrder(t.db, t.ctx, {
      orderedOn: '2026-06-01',
      currency: 'JPY',
      status: 'open',
      retailerId: shop.id,
      orderNumber: 'J1',
      totalMinor: 12000,
      lines: [{ kind: 'item', itemId: a.id, unitPriceMinor: 10000 }],
    });
    expect(dataCheckReport(t.db)).toContain('Tokyo #J1: total 12000 JPY, lines and charges say 10000 JPY');
  });

  it('looks past the newest 200 orders, and lists an order once (Antigravity review)', () => {
    const t = setup();
    const shop = createReference(t.db, t.ctx, 'retailer', { name: 'Midwest', kind: 'online' });
    const a = createItem(t.db, t.ctx, { category: 'locomotive', status: 'preordered' });
    order(t, shop.id, 'OLD', a.id);
    order(t, shop.id, 'old', createItem(t.db, t.ctx, { category: 'locomotive', status: 'preordered' }).id);
    for (let i = 0; i < 205; i++) {
      createOrder(t.db, t.ctx, { orderedOn: '2026-07-01', currency: 'USD', status: 'complete', totalMinor: 0 });
    }
    const b = createItem(t.db, t.ctx, { category: 'locomotive', status: 'owned' });
    const c = createItem(t.db, t.ctx, { category: 'locomotive', status: 'owned' });
    createOrder(t.db, t.ctx, {
      orderedOn: '2026-08-01',
      currency: 'USD',
      status: 'complete',
      retailerId: shop.id,
      orderNumber: 'TWO',
      totalMinor: 2000,
      lines: [
        { kind: 'item', itemId: b.id, unitPriceMinor: 1000 },
        { kind: 'item', itemId: c.id, unitPriceMinor: 1000 },
      ],
    });
    t.db.update(items).set({ deletedAt: 1 }).where(eq(items.id, b.id)).run();
    t.db.update(items).set({ deletedAt: 1 }).where(eq(items.id, c.id)).run();
    const found = checkCollection(t.db, t.collectionId);
    expect(found.find((f) => f.title.startsWith('Same seller'))?.count).toBe(1);
    expect(found.find((f) => f.title.startsWith('Orders listing'))?.examples).toEqual(['Midwest #TWO']);
  });

  it('a preorder only on a cancelled order is on no order; orders with no seller never match', () => {
    const t = setup();
    const a = createItem(t.db, t.ctx, { category: 'locomotive', status: 'preordered' });
    const b = createItem(t.db, t.ctx, { category: 'locomotive', status: 'preordered' });
    for (const [itemId, status] of [
      [a.id, 'cancelled'],
      [b.id, 'open'],
    ] as const) {
      createOrder(t.db, t.ctx, {
        orderedOn: '2026-06-01',
        currency: 'USD',
        status,
        orderNumber: '1001',
        totalMinor: 1000,
        lines: [{ kind: 'item', itemId, unitPriceMinor: 1000 }],
      });
    }
    createOrder(t.db, t.ctx, { orderedOn: '2026-06-02', currency: 'USD', status: 'open', orderNumber: '1001' });
    const found = checkCollection(t.db, t.collectionId);
    expect(found.map((f) => [f.title, f.count])).toEqual([
      ['Preorders that are on no order (no seller, nothing owed)', 1],
    ]);
  });

  it('a car owned in a set and preordered on its own is flagged (Antigravity review)', () => {
    const t = setup();
    const p = product(t, 'Pulpwood Flatcar');
    const set = createItem(t.db, t.ctx, { category: 'rolling_stock', status: 'owned' });
    t.db
      .insert(items)
      .values({
        collectionId: t.collectionId,
        category: 'rolling_stock',
        status: 'owned',
        statusChangedAt: 0,
        productId: p.id,
        currentRoadNumber: '8052',
        partOfItemId: set.id,
      })
      .run();
    const shop = createReference(t.db, t.ctx, 'retailer', { name: 'Trainworld', kind: 'online' });
    const loose = createItem(t.db, t.ctx, {
      category: 'rolling_stock',
      status: 'preordered',
      productId: p.id,
      currentRoadNumber: '8052',
    });
    order(t, shop.id, '9', loose.id);
    expect(titles(t)).toEqual(['Same model and road number with different statuses']);
  });

  it('an order with both a subtotal and a total off counts once (Codex review)', () => {
    const t = setup();
    const shop = createReference(t.db, t.ctx, 'retailer', { name: 'Midwest', kind: 'online' });
    const a = createItem(t.db, t.ctx, { category: 'locomotive', status: 'preordered' });
    createOrder(t.db, t.ctx, {
      orderedOn: '2026-06-01',
      currency: 'USD',
      status: 'open',
      retailerId: shop.id,
      orderNumber: 'B',
      subtotalMinor: 900,
      totalMinor: 1600,
      lines: [{ kind: 'item', itemId: a.id, unitPriceMinor: 1000 }],
    });
    const [f] = checkCollection(t.db, t.collectionId);
    expect(f?.count).toBe(1);
    expect(f?.examples[0]).toBe(
      'Midwest #B: subtotal 9.00 USD, lines say 10.00 USD; total 16.00 USD, lines and charges say 10.00 USD',
    );
  });

  it('finds track sold whole on a sale, and files missing from the attachments folder (2026-12-09)', () => {
    const t = setup();
    const lot = createItem(t.db, t.ctx, { category: 'track', trackingMode: 'lot' });
    // Made the way older releases allowed: a sale line on the lot, no pieces taken off.
    const sale = t.db
      .insert(orders)
      .values({
        collectionId: t.collectionId,
        direction: 'sale',
        orderedOn: '2026-06-01',
        currency: 'USD',
        status: 'complete',
        subtotalMinor: 500,
        totalMinor: 500,
      })
      .returning()
      .get();
    t.db
      .insert(orderLines)
      .values({
        collectionId: t.collectionId,
        orderId: sale.id,
        lineNo: 1,
        kind: 'item',
        itemId: lot.id,
        quantity: 1,
        unitPriceMinor: 500,
        lineTotalMinor: 500,
      })
      .run();
    const here = 'e'.repeat(64);
    const gone = 'f'.repeat(64);
    const dir = mkdtempSync(join(tmpdir(), 'rt-files-'));
    mkdirSync(join(dir, 'ee', 'ee'), { recursive: true });
    writeFileSync(join(dir, 'ee', 'ee', here), 'x');
    for (const sha of [here, gone]) {
      registerAttachment(t.db, t.ctx, {
        sha256: sha,
        sizeBytes: 1,
        mimeType: 'application/pdf',
        originalFilename: 'r.pdf',
        widthPx: null,
        heightPx: null,
        hasThumbnail: false,
        metadataStripped: false,
      });
    }
    expect(titles(t)).toEqual(['Track sold whole on a sale, with no pieces taken off']);
    const withFiles = checkCollection(t.db, t.collectionId, dir);
    expect(withFiles.map((f) => f.title)).toContain(
      'Photos and files missing from the attachments folder (archives will refuse)',
    );
    expect(withFiles.at(-1)?.examples).toEqual([gone]);
    rmSync(dir, { recursive: true, force: true });
  });
});
