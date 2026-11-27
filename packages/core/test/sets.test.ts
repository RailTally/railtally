import { afterEach, describe, expect, it } from 'vitest';
import {
  addToSet,
  changeItemStatus,
  createProduct,
  createReference,
  createSet,
  deleteItem,
  getItem,
  getProduct,
  getSet,
  itemCost,
  listTrackLots,
  removeFromSet,
  restoreItem,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function world() {
  const t = setup();
  const kato = createReference(t.db, t.ctx, 'manufacturer', { name: 'Kato' });
  const n = createReference(t.db, t.ctx, 'scale', { name: 'N', ratio: 160, gaugeMm: 9 });
  const amtk = createReference(t.db, t.ctx, 'road_name', { name: 'Amtrak', reportingMark: 'AMTK', kind: 'class1' });
  return { ...t, kato, n, amtk };
}

const starter = (w: ReturnType<typeof world>, status = 'owned') => ({
  product: { name: 'Amtrak starter set', manufacturerId: w.kato.id, catalogNumber: '106-0001', scaleId: w.n.id },
  contents: [
    { category: 'locomotive', name: 'P42 Genesis', roadNameId: w.amtk.id, roadNumber: '66' },
    { category: 'rolling_stock', name: 'Amfleet coach', roadNameId: w.amtk.id, quantity: 2 },
    { category: 'track', name: 'Unitrack curve R282', catalogNumber: '20-120', quantity: 12 },
    { category: 'electronics', name: 'Power pack' },
  ],
  item: {
    status,
    pricePaid: { amountMinor: 30000, currency: 'USD' },
    acquired: { on: '2026-11-01', precision: 'day' },
  },
});

describe('sets', () => {
  it('creates the set, its items, remembered contents, and track in the lots', () => {
    const w = world();
    const set = createSet(w.db, w.ctx, starter(w));
    expect(set.pack).toMatchObject({ role: 'pack', category: 'locomotive', status: 'owned' });
    expect(set.children.map((c) => c.category).sort()).toEqual([
      'electronics',
      'locomotive',
      'rolling_stock',
      'rolling_stock',
    ]);
    const loco = set.children.find((c) => c.category === 'locomotive');
    expect(loco).toMatchObject({ deliveredRoadNameId: w.amtk.id, deliveredRoadNumber: '66', costWeight: 3 });

    // Remembered on the set's product, track included.
    const product = getProduct(w.db, w.collectionId, set.pack.productId as string);
    expect(product.contents.map((c) => [c.childName, c.quantity])).toEqual([
      ['P42 Genesis', 1],
      ['Amfleet coach', 2],
      ['Unitrack curve R282', 12],
      ['Power pack', 1],
    ]);

    // Track went to its lot, not into the pack.
    expect(set.track).toEqual([expect.objectContaining({ name: 'Unitrack curve R282', pieces: 12 })]);
    expect(set.trackAdded).toBe(true);
    expect(listTrackLots(w.db, w.collectionId).map((l) => l.totalPieces)).toEqual([12]);

    // The price paid is split: loco 3 shares, each coach and the power pack 1 (of 6).
    expect(itemCost(w.db, w.collectionId, loco?.id as string).totalMinor).toBe(15000);
    const pp = set.children.find((c) => c.category === 'electronics');
    expect(itemCost(w.db, w.collectionId, pp?.id as string).totalMinor).toBe(5000);
  });

  it('fills in a saved set the second time and adds its track to the same lot', () => {
    const w = world();
    const first = createSet(w.db, w.ctx, starter(w));
    const again = createSet(w.db, w.ctx, { productId: first.pack.productId, item: { status: 'owned' } });
    expect(again.children).toHaveLength(4);
    expect(again.children.map((c) => c.productId).sort()).toEqual(first.children.map((c) => c.productId).sort());
    expect(listTrackLots(w.db, w.collectionId).map((l) => l.totalPieces)).toEqual([24]);
    expect(() => createSet(w.db, w.ctx, { productId: first.pack.productId, contents: starter(w).contents })).toThrow(
      /already saved/,
    );
  });

  it('uses track you already have', () => {
    const w = world();
    const { product: curve } = createProduct(w.db, w.ctx, {
      category: 'track',
      name: 'Curve 282mm',
      manufacturerId: w.kato.id,
      catalogNumber: '20-120',
      piecesPerPack: 4,
    });
    const set = createSet(w.db, w.ctx, starter(w));
    expect(set.track[0]?.productId).toBe(curve.id);
  });

  it('a preordered set sends its track when it arrives, only once', () => {
    const w = world();
    const set = createSet(w.db, w.ctx, starter(w, 'preordered'));
    expect(set.trackAdded).toBe(false);
    expect(listTrackLots(w.db, w.collectionId)).toHaveLength(0);
    const move = (to: string) =>
      changeItemStatus(w.db, w.ctx, set.pack.id, {
        to,
        version: getItem(w.db, w.collectionId, set.pack.id).version,
        cascade: true,
      });
    move('owned');
    expect(getItem(w.db, w.collectionId, set.children[0]?.id as string).status).toBe('owned');
    expect(listTrackLots(w.db, w.collectionId).map((l) => l.totalPieces)).toEqual([12]);
    expect(getSet(w.db, w.collectionId, set.pack.id).trackAdded).toBe(true);
    move('sold');
    move('owned');
    expect(listTrackLots(w.db, w.collectionId).map((l) => l.totalPieces)).toEqual([12]);
  });

  it('refuses a set of only track', () => {
    const w = world();
    expect(() =>
      createSet(w.db, w.ctx, {
        product: { name: 'Track set' },
        contents: [{ category: 'track', name: 'Straight', quantity: 4 }],
      }),
    ).toThrow(/Track page/);
  });

  it('adds and removes items and track after the set is made, updating the saved contents', () => {
    const w = world();
    const set = createSet(w.db, w.ctx, starter(w));
    const after = addToSet(w.db, w.ctx, set.pack.id, {
      contents: [
        { category: 'rolling_stock', name: 'Amfleet cafe' },
        { category: 'track', name: 'Unitrack straight 248', catalogNumber: '20-000', quantity: 4 },
      ],
    });
    expect(after.pieces.map((p) => p.name)).toContain('Amfleet cafe');
    const cafe = after.children.find((c) => !set.children.some((o) => o.id === c.id));
    expect(cafe).toMatchObject({ status: 'owned', costWeight: 1, partOfItemId: set.pack.id });
    // The set is owned, so the new track went straight to its lot.
    expect(
      listTrackLots(w.db, w.collectionId)
        .map((l) => l.totalPieces)
        .sort(),
    ).toEqual([12, 4]);
    let saved = getProduct(w.db, w.collectionId, set.pack.productId as string).contents;
    expect(saved.map((c) => c.childName)).toContain('Amfleet cafe');

    // Remove one coach (to the trash) and the straight track (saved contents only).
    const coach = after.pieces.find((p) => p.name === 'Amfleet coach');
    const straight = after.track.find((x) => x.name === 'Unitrack straight 248');
    removeFromSet(w.db, w.ctx, set.pack.id, { itemId: coach?.itemId });
    const final = removeFromSet(w.db, w.ctx, set.pack.id, { trackLineId: straight?.lineId });
    expect(final.pieces.filter((p) => p.name === 'Amfleet coach')).toHaveLength(1);
    expect(getItem(w.db, w.collectionId, coach?.itemId as string).deletedAt).not.toBeNull();
    expect(final.track.map((x) => x.name)).toEqual(['Unitrack curve R282']);
    saved = getProduct(w.db, w.collectionId, set.pack.productId as string).contents;
    expect(saved.find((c) => c.childName === 'Amfleet coach')?.quantity).toBe(1);

    // "This copy only" leaves the saved contents alone.
    const cafeId = final.pieces.find((p) => p.name === 'Amfleet cafe')?.itemId;
    removeFromSet(w.db, w.ctx, set.pack.id, { itemId: cafeId, updateSaved: false });
    saved = getProduct(w.db, w.collectionId, set.pack.productId as string).contents;
    expect(saved.map((c) => c.childName)).toContain('Amfleet cafe');
  });

  it('keeps at least one item in a set', () => {
    const w = world();
    const set = createSet(w.db, w.ctx, {
      product: { name: 'Loco only' },
      contents: [{ category: 'locomotive', name: 'SW1500' }],
    });
    expect(() => removeFromSet(w.db, w.ctx, set.pack.id, { itemId: set.children[0]?.id })).toThrow(/at least one/);
  });

  it('keeps track per copy: changing one copy leaves the other alone', () => {
    const w = world();
    const a = createSet(w.db, w.ctx, starter(w, 'preordered'));
    const b = createSet(w.db, w.ctx, { productId: a.pack.productId, item: { status: 'preordered' } });
    removeFromSet(w.db, w.ctx, a.pack.id, { trackLineId: a.track[0]?.lineId, updateSaved: false });
    expect(getSet(w.db, w.collectionId, a.pack.id).track).toHaveLength(0);
    expect(getSet(w.db, w.collectionId, b.pack.id).track.map((t) => t.pieces)).toEqual([12]);
    // Track added to a not-yet-owned copy without remembering still arrives with it.
    addToSet(w.db, w.ctx, a.pack.id, {
      contents: [{ category: 'track', name: 'Straight', catalogNumber: '20-000', quantity: 4 }],
      updateSaved: false,
    });
    changeItemStatus(w.db, w.ctx, a.pack.id, {
      to: 'owned',
      version: getItem(w.db, w.collectionId, a.pack.id).version,
      cascade: true,
    });
    expect(listTrackLots(w.db, w.collectionId).map((l) => [l.name, l.totalPieces])).toEqual([['Straight', 4]]);
  });

  it('takes the track back off the Track page when the set goes to the trash, and back on restore', () => {
    const w = world();
    const set = createSet(w.db, w.ctx, starter(w));
    expect(listTrackLots(w.db, w.collectionId).map((l) => l.totalPieces)).toEqual([12]);
    deleteItem(w.db, w.ctx, set.pack.id);
    expect(listTrackLots(w.db, w.collectionId).map((l) => l.totalPieces)).toEqual([0]);
    restoreItem(w.db, w.ctx, set.pack.id);
    expect(listTrackLots(w.db, w.collectionId).map((l) => l.totalPieces)).toEqual([12]);
    expect(getSet(w.db, w.collectionId, set.pack.id).trackAdded).toBe(true);
  });

  it('removing track from an owned set takes its loose pieces back', () => {
    const w = world();
    const set = createSet(w.db, w.ctx, starter(w));
    removeFromSet(w.db, w.ctx, set.pack.id, { trackLineId: set.track[0]?.lineId });
    expect(listTrackLots(w.db, w.collectionId).map((l) => l.totalPieces)).toEqual([0]);
  });

  it('joins track you already have even when the set has no manufacturer', () => {
    const w = world();
    const { product: curve } = createProduct(w.db, w.ctx, {
      category: 'track',
      name: 'Curve 282mm',
      manufacturerId: w.kato.id,
      catalogNumber: '20-120',
    });
    const set = createSet(w.db, w.ctx, {
      product: { name: 'No-name set' },
      contents: [
        { category: 'locomotive', name: 'Switcher' },
        { category: 'track', name: 'Curve', catalogNumber: '20-120', quantity: 4 },
      ],
    });
    expect(set.track[0]?.productId).toBe(curve.id);
  });
});
