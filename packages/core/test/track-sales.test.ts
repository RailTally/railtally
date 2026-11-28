import { afterEach, describe, expect, it } from 'vitest';
import {
  createItem,
  createOrder,
  createProduct,
  deleteOrder,
  getItem,
  getOrder,
  getTrackLot,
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
  createOrder(t.db, t.ctx, {
    orderedOn: '2026-01-01',
    currency: 'USD',
    lines: [{ kind: 'item', itemId: lot.id, unitPriceMinor: 8000 }],
  });
  recordTrackMovement(t.db, t.ctx, lot.id, {
    occurredOn: '2026-01-01',
    to: { bucket: 'loose' },
    pieces: 40,
    reason: 'purchase',
  });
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

  it('deleting the sale puts the pieces back; restoring takes them out again', () => {
    const { db, ctx, collectionId, lot } = lotWorld();
    const sale = sellTrackPieces(db, ctx, lot.id, { occurredOn: day, pieces: 10, priceMinor: 3000 });
    expect(() => undoLastMovement(db, ctx, lot.id)).toThrow(/Delete the sale/);
    deleteOrder(db, ctx, sale.id);
    expect(getTrackLot(db, collectionId, lot.id).totalPieces).toBe(40);
    expect(getItem(db, collectionId, lot.id).status).toBe('owned');
    restoreOrder(db, ctx, sale.id);
    expect(getTrackLot(db, collectionId, lot.id).totalPieces).toBe(30);
    expect(getOrder(db, collectionId, sale.id).deletedAt).toBeNull();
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
