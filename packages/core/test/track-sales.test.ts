import { trackMovements } from '@railtally/db/schema';
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createItem,
  createOrder,
  createProduct,
  deleteOrder,
  getItem,
  getOrder,
  getTrackLot,
  listTrackLots,
  lotCostOfPieces,
  openTrackPacks,
  recordTrackMovement,
  restoreOrder,
  sellTrackPieces,
  undoLastMovement,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const day = '2026-11-27';

function lotWorld() {
  const t = setup();
  const straight = createProduct(t.db, t.ctx, { category: 'track', name: 'Straight', piecesPerPack: 4 }).product;
  const lot = createItem(t.db, t.ctx, { productId: straight.id, trackingMode: 'lot', status: 'owned' });
  // 10 packs = 40 pieces for $80: $2 a piece.
  // Arrived: the order brings the packs; all of them opened.
  createOrder(t.db, t.ctx, {
    orderedOn: '2026-01-01',
    currency: 'USD',
    status: 'complete',
    lines: [{ kind: 'item', itemId: lot.id, quantity: 10, lineTotalMinor: 8000, unitPriceMinor: 0 }],
  });
  openTrackPacks(t.db, t.ctx, lot.id, { occurredOn: '2026-01-01', packs: 10 });
  return { ...t, lot };
}

describe('selling part of a track lot', () => {
  it('records a sale, takes the pieces out, keeps the lot owned, and works out the gain', () => {
    const { db, ctx, collectionId, lot } = lotWorld();
    const sale = sellTrackPieces(db, ctx, lot.id, { occurredOn: day, pieces: 10, priceMinor: 3000, feesMinor: 300 });
    expect(sale).toMatchObject({ direction: 'sale', status: 'complete' });
    // 10 pieces at $2 = $20 cost; cash in hand $27.
    expect(sale.lines[0]).toMatchObject({ quantity: 10, proceedsMinor: 2700, gainMinor: 700 });
    expect(getTrackLot(db, collectionId, lot.id).totalPieces).toBe(30);
    expect(getItem(db, collectionId, lot.id).status).toBe('owned');

    // A second sale from the same lot is fine.
    const again = sellTrackPieces(db, ctx, lot.id, { occurredOn: day, pieces: 5, priceMinor: 500 });
    expect(again.lines[0]?.gainMinor).toBe(500 - 1000);
    expect(getTrackLot(db, collectionId, lot.id).totalPieces).toBe(25);
  });

  it('selling a lot a piece at a time counts its whole cost, not a cent less (Codex adversarial review 2026-12-09, batch 6)', () => {
    const { db, ctx } = setup();
    const straight = createProduct(db, ctx, { category: 'track', name: 'Straight', piecesPerPack: 3 }).product;
    const lot = createItem(db, ctx, { productId: straight.id, trackingMode: 'lot', status: 'owned' });
    // 3 pieces for $1.00: 33.3 cents each.
    // Arrived: the order brings the packs; all of them opened.
    createOrder(db, ctx, {
      orderedOn: '2026-01-01',
      currency: 'USD',
      status: 'complete',
      lines: [{ kind: 'item', itemId: lot.id, lineTotalMinor: 100, unitPriceMinor: 0 }],
    });
    openTrackPacks(db, ctx, lot.id, { occurredOn: '2026-01-01', packs: 1 });
    const sales = ['2026-02-01', '2026-03-01', '2026-04-01'].map((occurredOn) =>
      sellTrackPieces(db, ctx, lot.id, { occurredOn, pieces: 1, priceMinor: 100 }),
    );
    // Read back afterwards: each sale's cost is 33, 34, 33 cents (cumulative rounding), $1 in all.
    const gains = sales.map((s) => getOrder(db, ctx.collectionId, s.id).lines[0]?.gainMinor as number);
    expect(gains.reduce((a, g) => a + g, 0)).toBe(300 - 100);
  });

  it('a sale cancelled before that rule (put back unflagged) is restored from where it went back (Codex adversarial review 2026-12-09, batch 6)', () => {
    const { db, ctx, collectionId, lot } = lotWorld();
    recordTrackMovement(db, ctx, lot.id, {
      occurredOn: day,
      from: { bucket: 'loose' },
      to: { bucket: 'loose', flag: 'for_sale' },
      pieces: 4,
      reason: 'flag',
    });
    const forSale = () => listTrackLots(db, collectionId).find((l) => l.itemId === lot.id)?.forSalePieces;
    const sale = sellTrackPieces(db, ctx, lot.id, { occurredOn: day, pieces: 4, flag: 'for_sale', priceMinor: 800 });
    deleteOrder(db, ctx, sale.id);
    // As the old code did: the pieces went back loose and unflagged.
    db.update(trackMovements)
      .set({ toFlag: 'none' })
      .where(and(eq(trackMovements.itemId, lot.id), eq(trackMovements.reason, 'count_correction')))
      .run();
    expect(forSale()).toBe(0);
    restoreOrder(db, ctx, sale.id);
    expect(forSale()).toBe(0);
    expect(getTrackLot(db, collectionId, lot.id).totalPieces).toBe(36);
  });

  it('only the sale writes movements linked to its line (Codex review of 580d90e)', () => {
    const { db, ctx, lot } = lotWorld();
    const sale = sellTrackPieces(db, ctx, lot.id, { occurredOn: day, pieces: 4, priceMinor: 800 });
    const lineId = sale.lines[0]?.id as string;
    expect(() =>
      recordTrackMovement(db, ctx, lot.id, {
        occurredOn: day,
        to: { bucket: 'loose', flag: 'set_aside' },
        pieces: 1,
        reason: 'count_correction',
        orderLineId: lineId,
      }),
    ).toThrow(/change with the sale/);
  });

  it('a sale of pieces flagged for sale goes back to them, and comes out of them again (Codex adversarial review 2026-12-09, batch 6)', () => {
    const { db, ctx, collectionId, lot } = lotWorld();
    recordTrackMovement(db, ctx, lot.id, {
      occurredOn: day,
      from: { bucket: 'loose' },
      to: { bucket: 'loose', flag: 'for_sale' },
      pieces: 10,
      reason: 'flag',
    });
    const forSale = () => listTrackLots(db, collectionId).find((l) => l.itemId === lot.id)?.forSalePieces;
    const sale = sellTrackPieces(db, ctx, lot.id, { occurredOn: day, pieces: 4, flag: 'for_sale', priceMinor: 800 });
    expect(forSale()).toBe(6);
    deleteOrder(db, ctx, sale.id);
    expect(forSale()).toBe(10);
    expect(getTrackLot(db, collectionId, lot.id).totalPieces).toBe(40);
    restoreOrder(db, ctx, sale.id);
    expect(forSale()).toBe(6);
    expect(getTrackLot(db, collectionId, lot.id).totalPieces).toBe(36);
  });

  it('deleting the sale puts the pieces back; restoring takes them out again', () => {
    const { db, ctx, collectionId, lot } = lotWorld();
    const sale = sellTrackPieces(db, ctx, lot.id, { occurredOn: day, pieces: 10, priceMinor: 3000 });
    expect(() => undoLastMovement(db, ctx, lot.id)).toThrow(/belongs to a sale/);
    deleteOrder(db, ctx, sale.id);
    expect(getTrackLot(db, collectionId, lot.id).totalPieces).toBe(40);
    expect(getItem(db, collectionId, lot.id).status).toBe('owned');
    // The put-back belongs to the sale too: undoing it and then restoring the sale would
    // take the pieces out twice (L2 review B6).
    expect(() => undoLastMovement(db, ctx, lot.id)).toThrow(/belongs to a sale/);
    restoreOrder(db, ctx, sale.id);
    expect(getTrackLot(db, collectionId, lot.id).totalPieces).toBe(30);
    expect(getOrder(db, collectionId, sale.id).deletedAt).toBeNull();
  });

  it('a note that happens to start with "From set:" changes nothing (L2 review B5)', () => {
    const { db, ctx, lot } = lotWorld();
    recordTrackMovement(db, ctx, lot.id, {
      occurredOn: '2026-02-01',
      to: { bucket: 'loose' },
      pieces: 40,
      reason: 'purchase',
      note: 'From set: grandpa gave me these',
    });
    // Counted as bought: 80 pieces for $80 is $1 a piece.
    const sale = sellTrackPieces(db, ctx, lot.id, { occurredOn: day, pieces: 10, priceMinor: 1000 });
    expect(sale.lines[0]?.gainMinor).toBe(0);
    deleteOrder(db, ctx, sale.id);
    // And it can be undone like any typo once it's the latest of the user's own entries.
    const t2 = lotWorld();
    recordTrackMovement(t2.db, t2.ctx, t2.lot.id, {
      occurredOn: '2026-02-01',
      to: { bucket: 'loose' },
      pieces: 4,
      reason: 'purchase',
      note: 'From set: typo',
    });
    expect(undoLastMovement(t2.db, t2.ctx, t2.lot.id).totalPieces).toBe(40);
  });

  it('refuses more pieces than are loose, and shows the gain as unknown without a cost', () => {
    const { db, ctx, lot } = lotWorld();
    expect(() => sellTrackPieces(db, ctx, lot.id, { occurredOn: day, pieces: 41, priceMinor: 100 })).toThrow(/Only 40/);

    const t = setup();
    const curve = createProduct(t.db, t.ctx, { category: 'track', name: 'Curve', piecesPerPack: 4 }).product;
    const free = createItem(t.db, t.ctx, { productId: curve.id, trackingMode: 'lot', status: 'owned' });
    recordTrackMovement(t.db, t.ctx, free.id, {
      occurredOn: day,
      to: { bucket: 'loose' },
      pieces: 8,
      reason: 'purchase',
    });
    expect(
      sellTrackPieces(t.db, t.ctx, free.id, { occurredOn: day, pieces: 2, priceMinor: 400 }).lines[0]?.gainMinor,
    ).toBeNull();
  });
});

describe('part of a lot at its average cost (L2 review B7)', () => {
  it('rounds half to even like every other split', () => {
    const t = setup();
    const straight = createProduct(t.db, t.ctx, { category: 'track', name: 'Straight', piecesPerPack: 1 }).product;
    const lot = createItem(t.db, t.ctx, { productId: straight.id, trackingMode: 'lot', status: 'owned' });
    // 2 pieces for $1.01: one piece is 50.5 cents.
    // Arrived: the order brings the packs; all of them opened.
    createOrder(t.db, t.ctx, {
      orderedOn: '2026-01-01',
      currency: 'USD',
      status: 'complete',
      lines: [{ kind: 'item', itemId: lot.id, quantity: 2, lineTotalMinor: 101, unitPriceMinor: 0 }],
    });
    openTrackPacks(t.db, t.ctx, lot.id, { occurredOn: '2026-01-01', packs: 2 });
    expect(lotCostOfPieces(t.db, t.collectionId, lot.id, 1)).toBe(50);
  });
});
