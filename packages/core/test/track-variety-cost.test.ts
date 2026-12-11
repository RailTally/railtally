// Opening a variety pack splits its cost by piece count (data-model §13 2026-12-11, T5): worked
// out from history, never stored; whole units that add up; an unknown cost stays unknown.
import { collections, memberships, trackMovements } from '@railtally/db/schema';
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buyTrackPieces,
  createItem,
  createProduct,
  deleteItem,
  INCLUDE_ALL,
  lotCostOfPieces,
  lotCostPool,
  openTrackPacks,
  purgeFromTrash,
  recordTrackMovement,
  sellTrackPieces,
  setProductContents,
  transferItems,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function world(childPieces: [string, number][]) {
  const s = setup();
  const children = childPieces.map(
    ([name]) => createProduct(s.db, s.ctx, { category: 'track', name, piecesPerPack: 1 }).product,
  );
  const pack = createProduct(s.db, s.ctx, { category: 'track', name: '20-091 variety pack' }).product;
  setProductContents(
    s.db,
    s.ctx,
    pack.id,
    children.map((c, i) => ({ childProductId: c.id, quantity: childPieces[i]?.[1] ?? 1 })),
  );
  const packLot = createItem(s.db, s.ctx, { productId: pack.id, trackingMode: 'lot' });
  const lotOf = (i: number) => createItem(s.db, s.ctx, { productId: children[i]?.id ?? '', trackingMode: 'lot' });
  return { ...s, children, packLot, lotOf };
}

describe('the cost of an opened variety pack', () => {
  it('is split over its pieces by piece count', () => {
    const { db, ctx, collectionId, packLot, lotOf } = world([
      ['S29', 4],
      ['S45.5', 2],
    ]);
    const s29 = lotOf(0);
    const s45 = lotOf(1);
    // 2 packs for $12.00: $6.00 a pack, 6 pieces in each.
    buyTrackPieces(db, ctx, packLot.id, { occurredOn: '2024-09-13', packs: 2, priceMinor: 1200 });
    openTrackPacks(db, ctx, packLot.id, { occurredOn: '2024-09-20', packs: 1 });
    expect(lotCostPool(db, collectionId, s29.id)).toEqual({ totalMinor: 400, pieces: 4 });
    expect(lotCostPool(db, collectionId, s45.id)).toEqual({ totalMinor: 200, pieces: 2 });
    expect(lotCostOfPieces(db, collectionId, s29.id, 1)).toBe(100);
    // The pack's own average doesn't move.
    expect(lotCostOfPieces(db, collectionId, packLot.id, 1)).toBe(600);
  });

  it('adds up exactly when it does not divide evenly', () => {
    const { db, ctx, collectionId, packLot, lotOf } = world([
      ['A', 1],
      ['B', 1],
      ['C', 1],
    ]);
    const lots = [lotOf(0), lotOf(1), lotOf(2)];
    buyTrackPieces(db, ctx, packLot.id, { occurredOn: '2024-09-13', packs: 1, priceMinor: 1000 });
    openTrackPacks(db, ctx, packLot.id, { occurredOn: '2024-09-20', packs: 1 });
    const shares = lots.map((l) => lotCostPool(db, collectionId, l.id).totalMinor as number);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(1000);
    expect([...shares].sort()).toEqual([333, 333, 334]);
  });

  it('averages with what the piece cost on its own, and prices its sale', () => {
    const { db, ctx, collectionId, packLot, lotOf } = world([
      ['S29', 4],
      ['S45.5', 2],
    ]);
    const s29 = lotOf(0);
    lotOf(1);
    buyTrackPieces(db, ctx, s29.id, { occurredOn: '2024-09-01', pieces: 4, priceMinor: 800 });
    buyTrackPieces(db, ctx, packLot.id, { occurredOn: '2024-09-13', packs: 1, priceMinor: 600 });
    openTrackPacks(db, ctx, packLot.id, { occurredOn: '2024-09-20', packs: 1 });
    // $8.00 for 4 + $4.00 for 4 from the pack: $1.50 a piece.
    expect(lotCostPool(db, collectionId, s29.id)).toEqual({ totalMinor: 1200, pieces: 8 });
    const sale = sellTrackPieces(db, ctx, s29.id, { occurredOn: '2024-10-01', pieces: 2, priceMinor: 500 });
    expect(sale.lines[0]?.gainMinor).toBe(500 - 300);
  });

  it('stays unknown when the pack had no price', () => {
    const { db, ctx, collectionId, packLot, lotOf } = world([['S29', 4]]);
    const s29 = lotOf(0);
    recordTrackMovement(db, ctx, packLot.id, {
      occurredOn: '2024-09-13',
      to: { bucket: 'sealed' },
      packs: 1,
      reason: 'purchase',
    });
    openTrackPacks(db, ctx, packLot.id, { occurredOn: '2024-09-20', packs: 1 });
    expect(lotCostPool(db, collectionId, s29.id)).toEqual({ totalMinor: null, pieces: 4 });
    expect(lotCostOfPieces(db, collectionId, s29.id, 1)).toBeNull();
  });
});

describe('the split survives (Codex review of 5be90c8)', () => {
  it('a lot that shares an opened pack with other track cannot be deleted forever alone', () => {
    const { db, ctx, collectionId, packLot, lotOf } = world([
      ['S29', 4],
      ['S45.5', 2],
    ]);
    const s29 = lotOf(0);
    const s45 = lotOf(1);
    buyTrackPieces(db, ctx, packLot.id, { occurredOn: '2024-09-13', packs: 1, priceMinor: 600 });
    openTrackPacks(db, ctx, packLot.id, { occurredOn: '2024-09-20', packs: 1 });
    deleteItem(db, ctx, s45.id);
    expect(() => purgeFromTrash(db, ctx, 'item', s45.id)).toThrow(/same opened variety pack/);
    expect(lotCostPool(db, collectionId, s29.id).totalMinor).toBe(400);
  });

  it('a transfer keeps the pieces linked to the pack they came out of', () => {
    const t = world([
      ['S29', 4],
      ['S45.5', 2],
    ]);
    const s29 = t.lotOf(0);
    const s45 = t.lotOf(1);
    buyTrackPieces(t.db, t.ctx, t.packLot.id, { occurredOn: '2024-09-13', packs: 1, priceMinor: 600 });
    openTrackPacks(t.db, t.ctx, t.packLot.id, { occurredOn: '2024-09-20', packs: 1 });
    const club = t.db
      .insert(collections)
      .values({ name: 'Club Layout', baseCurrency: 'USD', createdBy: t.userId })
      .returning()
      .get();
    t.db.insert(memberships).values({ collectionId: club.id, userId: t.userId, role: 'editor' }).run();
    const clubCtx = { collectionId: club.id, actor: t.ctx.actor };
    const result = transferItems(t.db, t.ctx, clubCtx, [t.packLot.id, s29.id, s45.id], {
      mode: 'give_away',
      include: INCLUDE_ALL,
    });
    const groups = result.itemIds.map((id) =>
      t.db
        .select({ groupId: trackMovements.groupId })
        .from(trackMovements)
        .where(and(eq(trackMovements.itemId, id), eq(trackMovements.reason, 'open_pack')))
        .get(),
    );
    expect(groups.every((g) => g?.groupId)).toBe(true);
    expect(new Set(groups.map((g) => g?.groupId)).size).toBe(1);
    // A new id here, not the one in the other collection.
    const original = t.db
      .select({ groupId: trackMovements.groupId })
      .from(trackMovements)
      .where(eq(trackMovements.itemId, s29.id))
      .all()
      .find((g) => g.groupId)?.groupId;
    expect(groups[0]?.groupId).not.toBe(original);
  });

  it('a transfer that leaves some of the pieces behind clears the link (cost unknown)', () => {
    const t = world([
      ['S29', 4],
      ['S45.5', 2],
    ]);
    const s29 = t.lotOf(0);
    t.lotOf(1);
    buyTrackPieces(t.db, t.ctx, t.packLot.id, { occurredOn: '2024-09-13', packs: 1, priceMinor: 600 });
    openTrackPacks(t.db, t.ctx, t.packLot.id, { occurredOn: '2024-09-20', packs: 1 });
    const club = t.db
      .insert(collections)
      .values({ name: 'Club Layout', baseCurrency: 'USD', createdBy: t.userId })
      .returning()
      .get();
    t.db.insert(memberships).values({ collectionId: club.id, userId: t.userId, role: 'editor' }).run();
    const result = transferItems(t.db, t.ctx, { collectionId: club.id, actor: t.ctx.actor }, [t.packLot.id, s29.id], {
      mode: 'give_away',
      include: INCLUDE_ALL,
    });
    for (const id of result.itemIds) {
      const linked = t.db
        .select({ groupId: trackMovements.groupId })
        .from(trackMovements)
        .where(and(eq(trackMovements.itemId, id), eq(trackMovements.reason, 'open_pack')))
        .all();
      expect(linked.every((m) => m.groupId === null)).toBe(true);
    }
  });
});
