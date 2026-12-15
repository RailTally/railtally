import { afterEach, describe, expect, it } from 'vitest';
import {
  CoreError,
  createItem,
  createProduct,
  getTrackLot,
  listItems,
  openTrackPacks,
  recordTrackMovement,
  setProductContents,
  undoLastMovement,
  updateItem,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function errorCode(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof CoreError ? e.code : `not a CoreError: ${String(e)}`;
  }
}

const day = '2026-11-24';

function world() {
  const s = setup();
  const straight = createProduct(s.db, s.ctx, {
    category: 'track',
    name: 'Unitrack 248mm straight',
    catalogNumber: '20-000',
    piecesPerPack: 4,
  }).product;
  const lot = createItem(s.db, s.ctx, { productId: straight.id, trackingMode: 'lot' });
  return { ...s, straight, lot };
}

const buy = (packs: number) => ({ occurredOn: day, to: { bucket: 'sealed' }, packs, reason: 'purchase' });

describe('track lots', () => {
  it('counts are the sum of movements, shown in pieces and packs', () => {
    const { db, ctx, lot } = world();
    recordTrackMovement(db, ctx, lot.id, buy(3));
    openTrackPacks(db, ctx, lot.id, { occurredOn: day });
    const view = recordTrackMovement(db, ctx, lot.id, {
      occurredOn: day,
      from: { bucket: 'loose' },
      to: { bucket: 'on_layout' },
      pieces: 3,
      reason: 'install',
    });
    expect(view.piecesPerPack).toBe(4);
    expect(view.balance).toEqual([
      { bucket: 'sealed', flag: 'none', pieces: 8, packs: 2, extraPieces: 0 },
      { bucket: 'loose', flag: 'none', pieces: 1, packs: 0, extraPieces: 1 },
      { bucket: 'on_layout', flag: 'none', pieces: 3, packs: 0, extraPieces: 3 },
    ]);
    expect(view.totalPieces).toBe(12);
    expect(view.movements).toHaveLength(3);
  });

  it('never goes negative, keeps sealed packs whole, and checks reasons', () => {
    const { db, ctx, lot } = world();
    recordTrackMovement(db, ctx, lot.id, buy(1));
    const tooMany = { occurredOn: day, from: { bucket: 'sealed' }, packs: 2, reason: 'sell' };
    expect(errorCode(() => recordTrackMovement(db, ctx, lot.id, tooMany))).toBe('validation_failed');
    const halfPack = {
      occurredOn: day,
      from: { bucket: 'sealed' },
      to: { bucket: 'loose' },
      pieces: 2,
      reason: 'open_pack',
    };
    expect(errorCode(() => recordTrackMovement(db, ctx, lot.id, halfPack))).toBe('validation_failed');
    const fromNowhere = { occurredOn: day, to: { bucket: 'loose' }, pieces: 1, reason: 'install' };
    expect(errorCode(() => recordTrackMovement(db, ctx, lot.id, fromNowhere))).toBe('validation_failed');
    const both = { occurredOn: day, to: { bucket: 'loose' }, pieces: 1, packs: 1, reason: 'purchase' };
    expect(errorCode(() => recordTrackMovement(db, ctx, lot.id, both))).toBe('validation_failed');
    const same = { occurredOn: day, from: { bucket: 'sealed' }, to: { bucket: 'sealed' }, packs: 1, reason: 'flag' };
    expect(errorCode(() => recordTrackMovement(db, ctx, lot.id, same))).toBe('validation_failed');
    expect(getTrackLot(db, ctx.collectionId, lot.id).totalPieces).toBe(4);
  });

  it('flags pieces for sale as a separate balance', () => {
    const { db, ctx, lot } = world();
    recordTrackMovement(db, ctx, lot.id, buy(2));
    const view = recordTrackMovement(db, ctx, lot.id, {
      occurredOn: day,
      from: { bucket: 'sealed' },
      to: { bucket: 'sealed', flag: 'for_sale' },
      packs: 1,
      reason: 'flag',
    });
    expect(view.balance.map((b) => [b.flag, b.packs])).toEqual([
      ['none', 1],
      ['for_sale', 1],
    ]);
  });

  it('refuses unit items', () => {
    const { db, ctx } = world();
    const unit = createItem(db, ctx, { category: 'track' });
    expect(errorCode(() => recordTrackMovement(db, ctx, unit.id, buy(1)))).toBe('validation_failed');
  });

  it('opens a mixed pack into the loose buckets of each contained product, creating lots as needed', () => {
    const { db, ctx, straight, lot } = world();
    const curve = createProduct(db, ctx, { category: 'track', name: 'Curve R315', piecesPerPack: 4 }).product;
    const variety = createProduct(db, ctx, { category: 'track', name: 'Variety pack V1', piecesPerPack: 1 }).product;
    setProductContents(db, ctx, variety.id, [
      { childProductId: straight.id, quantity: 4 },
      { childProductId: curve.id, quantity: 8 },
    ]);
    const box = createItem(db, ctx, { productId: variety.id, trackingMode: 'lot' });
    recordTrackMovement(db, ctx, box.id, buy(2));

    const changed = openTrackPacks(db, ctx, box.id, { occurredOn: day });
    expect(changed).toHaveLength(3);
    expect(getTrackLot(db, ctx.collectionId, box.id).totalPieces).toBe(1);
    // Contents quantities are pieces per pack: 4 straights, 8 curves.
    expect(getTrackLot(db, ctx.collectionId, lot.id).balance).toEqual([
      { bucket: 'loose', flag: 'none', pieces: 4, packs: 1, extraPieces: 0 },
    ]);
    const curveLot = listItems(db, ctx.collectionId, { productId: curve.id })[0];
    expect(curveLot?.trackingMode).toBe('lot');
    expect(getTrackLot(db, ctx.collectionId, curveLot?.id ?? '').totalPieces).toBe(8);
    const groups = new Set(
      changed.flatMap((v) => v.movements.filter((m) => m.reason === 'open_pack').map((m) => m.groupId)),
    );
    expect(groups.size).toBe(1);
  });

  it('undoes the last recorded entry, one at a time, newest recorded first', () => {
    const { db, ctx, lot } = world();
    recordTrackMovement(db, ctx, lot.id, buy(2));
    openTrackPacks(db, ctx, lot.id, { occurredOn: day });
    expect(undoLastMovement(db, ctx, lot.id).balance).toEqual([
      { bucket: 'sealed', flag: 'none', pieces: 8, packs: 2, extraPieces: 0 },
    ]);
    // Undo goes by when it was recorded, not by its date.
    recordTrackMovement(db, ctx, lot.id, { ...buy(1), occurredOn: '2026-01-01' });
    recordTrackMovement(db, ctx, lot.id, {
      occurredOn: day,
      from: { bucket: 'sealed' },
      to: { bucket: 'loose' },
      packs: 3,
      reason: 'open_pack',
    });
    undoLastMovement(db, ctx, lot.id); // the move of 3 packs
    expect(getTrackLot(db, ctx.collectionId, lot.id).totalPieces).toBe(12);
    undoLastMovement(db, ctx, lot.id); // the backdated purchase
    undoLastMovement(db, ctx, lot.id); // the first purchase
    expect(errorCode(() => undoLastMovement(db, ctx, lot.id))).toBe('validation_failed');
  });

  it('undoes a mixed pack in every lot it filled', () => {
    const { db, ctx, straight, lot } = world();
    recordTrackMovement(db, ctx, lot.id, buy(1));
    recordTrackMovement(db, ctx, lot.id, { ...buy(1), occurredOn: '2026-01-01', packs: 1 });
    const variety = createProduct(db, ctx, { category: 'track', name: 'Variety', piecesPerPack: 1 }).product;
    setProductContents(db, ctx, variety.id, [{ childProductId: straight.id, quantity: 4 }]);
    const box = createItem(db, ctx, { productId: variety.id, trackingMode: 'lot' });
    recordTrackMovement(db, ctx, box.id, buy(1));
    openTrackPacks(db, ctx, box.id, { occurredOn: day });
    expect(getTrackLot(db, ctx.collectionId, lot.id).totalPieces).toBe(12);
    undoLastMovement(db, ctx, box.id);
    expect(getTrackLot(db, ctx.collectionId, lot.id).totalPieces).toBe(8);
    expect(getTrackLot(db, ctx.collectionId, box.id).totalPieces).toBe(1);

    const used = world();
    recordTrackMovement(used.db, used.ctx, used.lot.id, {
      occurredOn: day,
      to: { bucket: 'loose' },
      pieces: 4,
      reason: 'purchase',
    });
    recordTrackMovement(used.db, used.ctx, used.lot.id, {
      occurredOn: day,
      from: { bucket: 'loose' },
      to: { bucket: 'on_layout' },
      pieces: 4,
      reason: 'install',
    });
    recordTrackMovement(used.db, used.ctx, used.lot.id, {
      occurredOn: '2026-01-01',
      to: { bucket: 'loose' },
      pieces: 2,
      reason: 'purchase',
    });
    undoLastMovement(used.db, used.ctx, used.lot.id); // backdated 2, unused
    undoLastMovement(used.db, used.ctx, used.lot.id); // the install
    expect(getTrackLot(used.db, used.ctx.collectionId, used.lot.id).balance).toEqual([
      { bucket: 'loose', flag: 'none', pieces: 4, packs: 1, extraPieces: 0 },
    ]);
  });
});

describe('linking a lot to another catalog entry (review C3)', () => {
  it('refuses a pack size that would split its sealed pieces, and takes one they divide into', () => {
    const { db, ctx } = setup();
    const lot = createItem(db, ctx, { category: 'track', name: 'Straights', trackingMode: 'lot' });
    recordTrackMovement(db, ctx, lot.id, { occurredOn: day, to: { bucket: 'sealed' }, pieces: 2, reason: 'purchase' });
    const four = createProduct(db, ctx, { category: 'track', name: 'Straight x4', piecesPerPack: 4 }).product;
    const two = createProduct(db, ctx, { category: 'track', name: 'Straight x2', piecesPerPack: 2 }).product;
    expect(errorCode(() => updateItem(db, ctx, lot.id, { version: lot.version, productId: four.id }))).toBe(
      'validation_failed',
    );
    const linked = updateItem(db, ctx, lot.id, { version: lot.version, productId: two.id });
    expect(linked.productId).toBe(two.id);
    expect(getTrackLot(db, ctx.collectionId, lot.id).balance[0]).toMatchObject({ pieces: 2, packs: 1 });
  });
});
