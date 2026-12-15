// Counted track bought on purchase orders (data-model §13 2026-12-11 "Counted track", T3): a lot
// line brings quantity × pieces per pack into Sealed while its order is complete.
import { orderLines, products, trackMovements } from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buyTrackPieces,
  CoreError,
  createItem,
  createOrder,
  createProduct,
  deleteOrder,
  getOrder,
  getProduct,
  getTrackLot,
  itemCost,
  lotCostOfPieces,
  openTrackPacks,
  recordTrackMovement,
  restoreOrder,
  trackLotFor,
  undoLastMovement,
  updateOrder,
  updateProduct,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function keyOf(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof CoreError ? (e.message as string) : `not a CoreError: ${String(e)}`;
  }
}

function world() {
  const s = setup();
  const product = createProduct(s.db, s.ctx, {
    category: 'track',
    name: 'Unitrack 248mm straight',
    catalogNumber: '20-000',
    piecesPerPack: 4,
  }).product;
  const lot = createItem(s.db, s.ctx, { productId: product.id, trackingMode: 'lot' });
  const sealed = () =>
    getTrackLot(s.db, s.ctx.collectionId, lot.id)
      .balance.filter((b) => b.bucket === 'sealed')
      .reduce((a, b) => a + b.pieces, 0);
  const order = (status: string, quantity = 2, orderedOn = '2024-09-13') =>
    createOrder(s.db, s.ctx, {
      orderedOn,
      currency: 'JPY',
      status,
      lines: [{ kind: 'item', itemId: lot.id, quantity, unitPriceMinor: 1000 }],
    });
  return { ...s, product, lot, sealed, order };
}

describe('counted track on purchase orders', () => {
  it('arrives sealed when the order is complete, and goes with it', () => {
    const { db, ctx, sealed, order } = world();
    const o = order('open');
    expect(sealed()).toBe(0);
    const done = updateOrder(db, ctx, o.id, { version: o.version, status: 'complete' });
    expect(sealed()).toBe(8);
    const reopened = updateOrder(db, ctx, o.id, { version: done.version, status: 'open' });
    expect(sealed()).toBe(0);
    const again = updateOrder(db, ctx, o.id, { version: reopened.version, status: 'complete' });
    const cancelled = updateOrder(db, ctx, o.id, { version: again.version, status: 'cancelled' });
    expect(sealed()).toBe(0);
    updateOrder(db, ctx, o.id, { version: cancelled.version, status: 'complete' });
    expect(sealed()).toBe(8);
    deleteOrder(db, ctx, o.id);
    expect(sealed()).toBe(0);
    restoreOrder(db, ctx, o.id);
    expect(sealed()).toBe(8);
  });

  it('follows the line and the order date', () => {
    const { db, ctx, lot, sealed, order } = world();
    const o = order('complete');
    const line = o.lines[0];
    const more = updateOrder(db, ctx, o.id, {
      version: o.version,
      orderedOn: '2024-09-14',
      lines: [{ id: line?.id, kind: 'item', itemId: lot.id, quantity: 3, unitPriceMinor: 1000 }],
    });
    expect(sealed()).toBe(12);
    const moves = getTrackLot(db, ctx.collectionId, lot.id).movements;
    expect(moves).toHaveLength(1);
    expect(moves[0]?.occurredOn).toBe('2024-09-14');
    updateOrder(db, ctx, o.id, {
      version: more.version,
      lines: [{ kind: 'expense', description: 'Shipping', unitPriceMinor: 500 }],
    });
    expect(sealed()).toBe(0);
  });

  it('a corrected order keeps its entry, so Undo still works on later ones (review C4)', () => {
    const { db, ctx, lot, order } = world();
    const o = order('complete', 2);
    const first = getTrackLot(db, ctx.collectionId, lot.id).movements[0];
    openTrackPacks(db, ctx, lot.id, { occurredOn: '2024-09-20', packs: 1 });
    const line = o.lines[0];
    updateOrder(db, ctx, o.id, {
      version: o.version,
      orderedOn: '2024-09-12',
      lines: [{ id: line?.id, kind: 'item', itemId: lot.id, quantity: 3, unitPriceMinor: 1000 }],
    });
    const purchase = getTrackLot(db, ctx.collectionId, lot.id).movements.find((m) => m.reason === 'purchase');
    expect(purchase).toMatchObject({
      id: first?.id,
      createdAt: first?.createdAt,
      pieces: 12,
      occurredOn: '2024-09-12',
    });
    // The opened pack is still the latest entry.
    const after = undoLastMovement(db, ctx, lot.id);
    expect(after.movements).toHaveLength(1);
  });

  it('may be bought on any number of orders', () => {
    const { sealed, order } = world();
    order('complete', 2);
    order('complete', 1, '2025-01-02');
    expect(sealed()).toBe(12);
  });

  it('refuses taking back pieces already opened, and changes nothing', () => {
    const { db, ctx, lot, sealed, order } = world();
    const o = order('complete', 1);
    openTrackPacks(db, ctx, lot.id, { occurredOn: '2024-09-20', packs: 1 });
    expect(keyOf(() => updateOrder(db, ctx, o.id, { version: o.version, status: 'open' }))).toMatch(/already opened/);
    expect(getOrder(db, ctx.collectionId, o.id).status).toBe('complete');
    expect(keyOf(() => deleteOrder(db, ctx, o.id))).toMatch(/already opened/);
    expect(sealed()).toBe(0);
    expect(getTrackLot(db, ctx.collectionId, lot.id).movements).toHaveLength(2);
  });

  it('costs what every complete order paid for it', () => {
    const { db, ctx, lot } = world();
    const buy = (status: string, quantity: number, unitPriceMinor: number) =>
      createOrder(db, ctx, {
        orderedOn: '2024-09-13',
        currency: 'USD',
        status,
        lines: [{ kind: 'item', itemId: lot.id, quantity, unitPriceMinor }],
      });
    buy('complete', 2, 1000);
    buy('complete', 1, 1500);
    buy('open', 5, 999); // not here yet: neither its pieces nor its price count
    expect(itemCost(db, ctx.collectionId, lot.id).totalMinor).toBe(3500);
    // 12 pieces for 35.00: 4 pieces cost 11.67.
    expect(lotCostOfPieces(db, ctx.collectionId, lot.id, 4)).toBe(1167);
  });

  it('an order from before leaves track to what was recorded by hand (Codex review of 1142b38)', () => {
    const { db, ctx, lot, sealed, order } = world();
    const o = order('complete');
    // As migration 0032 leaves a line made before: its packs were recorded with Bought.
    db.update(orderLines).set({ addsTrack: false }).where(eq(orderLines.orderId, o.id)).run();
    db.delete(trackMovements).where(eq(trackMovements.itemId, lot.id)).run();
    recordTrackMovement(db, ctx, lot.id, {
      occurredOn: '2024-09-13',
      to: { bucket: 'sealed' },
      packs: 2,
      reason: 'purchase',
    });
    const edited = updateOrder(db, ctx, o.id, { version: o.version, notes: 'Plaza Japan' });
    expect(sealed()).toBe(8);
    updateOrder(db, ctx, o.id, { version: edited.version, status: 'open' });
    expect(sealed()).toBe(8);
  });

  it('a line from before can be taken off; its hand-recorded pieces stay (Codex review of 506b1d9)', () => {
    const { db, ctx, lot, sealed, order } = world();
    const o = order('complete');
    db.update(orderLines).set({ addsTrack: false }).where(eq(orderLines.orderId, o.id)).run();
    // An older release let Bought name the line.
    openTrackPacks(db, ctx, lot.id, { occurredOn: '2024-09-20', packs: 1 });
    db.update(trackMovements).set({ orderLineId: o.lines[0]?.id }).where(eq(trackMovements.itemId, lot.id)).run();
    updateOrder(db, ctx, o.id, {
      version: o.version,
      lines: [{ kind: 'expense', description: 'Shipping', unitPriceMinor: 500 }],
    });
    expect(sealed()).toBe(4);
    expect(getTrackLot(db, ctx.collectionId, lot.id).movements.map((m) => m.orderLineId)).toEqual([null, null]);
  });

  it("never takes another lot's pieces (Codex review of 1142b38)", () => {
    const { db, ctx, lot, order } = world();
    const other = createItem(db, ctx, {
      productId: createProduct(db, ctx, { category: 'track', name: 'Curve', piecesPerPack: 2 }).product.id,
      trackingMode: 'lot',
    });
    const o = order('complete');
    // An older release let a movement on another lot name this line.
    db.insert(trackMovements)
      .values({
        collectionId: ctx.collectionId,
        itemId: other.id,
        occurredOn: '2024-09-13',
        toBucket: 'sealed',
        pieces: 2,
        reason: 'purchase',
        orderLineId: o.lines[0]?.id,
      })
      .run();
    const reopened = updateOrder(db, ctx, o.id, { version: o.version, status: 'open' });
    deleteOrder(db, ctx, reopened.id);
    expect(getTrackLot(db, ctx.collectionId, other.id).totalPieces).toBe(2);
    expect(getTrackLot(db, ctx.collectionId, lot.id).totalPieces).toBe(0);
  });

  it("Undo leaves an order's pieces to the order", () => {
    const { db, ctx, lot, order } = world();
    order('complete');
    expect(keyOf(() => undoLastMovement(db, ctx, lot.id))).toMatch(/came with an order/);
  });

  it('a variety pack arrives in whole packs', () => {
    const { db, ctx } = world();
    const s29 = createProduct(db, ctx, { category: 'track', name: 'S29' }).product;
    const pack = createProduct(db, ctx, { category: 'track', name: '20-091' }).product;
    updateProduct(db, ctx, pack.id, { version: pack.version, contents: [{ childProductId: s29.id, quantity: 4 }] });
    const lot = createItem(db, ctx, { productId: pack.id, trackingMode: 'lot' });
    createOrder(db, ctx, {
      orderedOn: '2024-09-13',
      currency: 'JPY',
      status: 'complete',
      lines: [{ kind: 'item', itemId: lot.id, quantity: 2, unitPriceMinor: 1000 }],
    });
    const view = getTrackLot(db, ctx.collectionId, lot.id);
    expect(view.balance.find((b) => b.bucket === 'sealed')).toMatchObject({ pieces: 2, packs: 2 });
  });

  it('a corrected pack size changes what the orders brought (§13 2026-12-11)', () => {
    const { db, ctx, product, sealed, order } = world();
    order('complete', 2);
    const v = getProduct(db, ctx.collectionId, product.id).version;
    // The box really holds 6: 2 packs now bring 12.
    updateProduct(db, ctx, product.id, { version: v, piecesPerPack: 6 });
    expect(sealed()).toBe(12);
  });
});

describe('Bought on the Track page (§13 2026-12-11, T4)', () => {
  it('with a price makes a complete one-line purchase that brings the packs', () => {
    const { db, ctx, lot, sealed } = world();
    const order = buyTrackPieces(db, ctx, lot.id, { occurredOn: '2024-09-13', packs: 2, priceMinor: 1800 });
    expect(order).toMatchObject({ direction: 'purchase', status: 'complete', totalMinor: 1800 });
    expect(order.lines).toHaveLength(1);
    expect(order.lines[0]).toMatchObject({ itemId: lot.id, quantity: 2, lineTotalMinor: 1800 });
    expect(sealed()).toBe(8);
    expect(itemCost(db, ctx.collectionId, lot.id).totalMinor).toBe(1800);
  });

  it('a show lot of loose pieces arrives loose, and a pack size leaves it alone', () => {
    const { db, ctx, product, lot, sealed } = world();
    const order = buyTrackPieces(db, ctx, lot.id, { occurredOn: '2024-09-13', pieces: 7, priceMinor: 700 });
    const loose = () =>
      getTrackLot(db, ctx.collectionId, lot.id)
        .balance.filter((b) => b.bucket === 'loose')
        .reduce((a, b) => a + b.pieces, 0);
    expect(loose()).toBe(7);
    expect(sealed()).toBe(0);
    expect(lotCostOfPieces(db, ctx.collectionId, lot.id, 7)).toBe(700);
    updateProduct(db, ctx, product.id, {
      version: getProduct(db, ctx.collectionId, product.id).version,
      piecesPerPack: 6,
    });
    expect(loose()).toBe(7);
    // Reopened like any order: the pieces go back.
    updateOrder(db, ctx, order.id, { version: order.version, status: 'open' });
    expect(loose()).toBe(0);
  });

  it('needs packs or pieces, and only owned counted track', () => {
    const { db, ctx, lot } = world();
    expect(keyOf(() => buyTrackPieces(db, ctx, lot.id, { occurredOn: '2024-09-13', priceMinor: 100 }))).toMatch(
      /not valid/,
    );
    const unit = createItem(db, ctx, { category: 'track' });
    expect(
      keyOf(() => buyTrackPieces(db, ctx, unit.id, { occurredOn: '2024-09-13', packs: 1, priceMinor: 100 })),
    ).toMatch(/counted track/);
    // Loose pieces only fit counted track on a purchase.
    expect(
      keyOf(() =>
        createOrder(db, ctx, {
          orderedOn: '2024-09-13',
          currency: 'USD',
          lines: [{ kind: 'item', itemId: unit.id, unitPriceMinor: 100, arrivesLoose: true }],
        }),
      ),
    ).toMatch(/loose pieces/);
    // ...and never on an expense line (review C7).
    expect(
      keyOf(() =>
        createOrder(db, ctx, {
          orderedOn: '2024-09-13',
          currency: 'USD',
          lines: [{ kind: 'expense', description: 'Shipping', unitPriceMinor: 500, arrivesLoose: true }],
        }),
      ),
    ).toMatch(/loose pieces/);
  });
});

describe('New track from an order line (§13 2026-12-11, T6)', () => {
  it("gives the catalog entry's lot: the one already there, else a new one", () => {
    const { db, ctx, product, lot } = world();
    expect(trackLotFor(db, ctx, { productId: product.id })).toMatchObject({ lot: { id: lot.id }, created: false });
    const other = createProduct(db, ctx, { category: 'track', name: 'S62', piecesPerPack: 2 }).product;
    const made = trackLotFor(db, ctx, { productId: other.id });
    expect(made.created).toBe(true);
    expect(made.lot).toMatchObject({ trackingMode: 'lot', productId: other.id, status: 'owned' });
    expect(trackLotFor(db, ctx, { productId: other.id })).toMatchObject({ lot: { id: made.lot.id }, created: false });
    const loco = createProduct(db, ctx, { category: 'locomotive', name: 'SD40-2' }).product;
    expect(keyOf(() => trackLotFor(db, ctx, { productId: loco.id }))).toMatch(/not track/);
  });

  it('makes a new entry, its contents and its lot together, or none of them', () => {
    const { db, ctx, collectionId, product } = world();
    const made = trackLotFor(db, ctx, {
      product: { name: '20-091 variety', catalogNumber: '20-091', piecesPerPack: 1 },
      contents: [{ childProductId: product.id, quantity: 2 }],
    });
    expect(made.created).toBe(true);
    const entry = getProduct(db, collectionId, made.lot.productId as string);
    expect(entry.contents.map((c) => c.childProductId)).toEqual([product.id]);
    const count = () => db.select().from(products).all().length;
    const before = count();
    expect(() =>
      trackLotFor(db, ctx, {
        product: { name: 'bad pack', piecesPerPack: 4 },
        contents: [{ childProductId: product.id, quantity: 2 }],
      }),
    ).toThrow();
    expect(count()).toBe(before);
  });
});
