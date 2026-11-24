import { afterEach, describe, expect, it } from 'vitest';
import {
  CoreError,
  changeItemStatus,
  createPack,
  createProduct,
  createReference,
  deleteItem,
  getItem,
  getPack,
  listItems,
  packCostShares,
  restoreItem,
  setCostWeights,
  setProductContents,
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

function world() {
  const s = setup();
  const set = createProduct(s.db, s.ctx, { category: 'rolling_stock', name: 'Hopper 3-pack' }).product;
  const hopper = createProduct(s.db, s.ctx, {
    category: 'rolling_stock',
    name: 'Hopper',
    factoryRoadNumber: '0101',
  }).product;
  const caboose = createProduct(s.db, s.ctx, { category: 'rolling_stock', name: 'Caboose' }).product;
  const loco = createProduct(s.db, s.ctx, { category: 'locomotive', name: 'GP9' }).product;
  setProductContents(s.db, s.ctx, set.id, [
    { childProductId: hopper.id, quantity: 2 },
    { childProductId: caboose.id, quantity: 1 },
  ]);
  return { ...s, set, hopper, caboose, loco };
}

describe('creating packs', () => {
  it("expands the product's contents into child items that share the pack's status and location", () => {
    const { db, ctx, set, hopper } = world();
    const shelf = createReference(db, ctx, 'location', { name: 'Shelf A', kind: 'storage' });
    const { pack, children } = createPack(db, ctx, {
      productId: set.id,
      status: 'preordered',
      locationId: shelf.id,
      acquired: { on: '2026-11-01', precision: 'month' },
    });
    expect(pack).toMatchObject({ role: 'pack', category: 'rolling_stock', status: 'preordered', equipment: null });
    expect(children).toHaveLength(3);
    expect(children.map((c) => c.productId)).toEqual([hopper.id, hopper.id, expect.any(String)]);
    for (const child of children) {
      expect(child).toMatchObject({
        partOfItemId: pack.id,
        status: 'preordered',
        locationId: shelf.id,
        acquiredOn: '2026-11-01',
        costWeight: 1,
        role: 'normal',
      });
    }
    expect(children[0]?.currentRoadNumber).toBe('0101');
    expect(getItem(db, ctx.collectionId, children[0]?.id ?? '').equipment).not.toBeNull();
  });

  it('makes N children from { productId, quantity } and takes their shared category', () => {
    const { db, ctx, hopper } = world();
    const { pack, children } = createPack(db, ctx, {
      name: 'Lot of 17',
      children: [{ productId: hopper.id, quantity: 17 }],
    });
    expect(pack.category).toBe('rolling_stock');
    expect(children).toHaveLength(17);
  });

  it('needs a category for mixed packs, at least one child, and no details on the pack', () => {
    const { db, ctx, hopper, loco } = world();
    expect(
      errorCode(() =>
        createPack(db, ctx, { name: 'Set', children: [{ productId: hopper.id }, { productId: loco.id }] }),
      ),
    ).toBe('validation_failed');
    const mixed = createPack(db, ctx, {
      name: 'Train set',
      category: 'locomotive',
      children: [{ productId: loco.id, costWeight: 3 }, { productId: hopper.id }],
    });
    expect(mixed.children.map((c) => [c.category, c.costWeight])).toEqual([
      ['locomotive', 3],
      ['rolling_stock', 1],
    ]);
    expect(errorCode(() => createPack(db, ctx, { name: 'Empty', category: 'accessory', children: [] }))).toBe(
      'validation_failed',
    );
    expect(errorCode(() => createPack(db, ctx, { name: 'No contents', category: 'accessory' }))).toBe(
      'validation_failed',
    );
    expect(errorCode(() => updateItem(db, ctx, mixed.pack.id, { version: 1, equipment: { weightG: 1 } }))).toBe(
      'validation_failed',
    );
  });

  it('keeps draft-only callers to draft packs', () => {
    const { db, ctx, set } = world();
    const { pack, children } = createPack(db, ctx, { productId: set.id }, { draftOnly: true });
    expect(pack).toMatchObject({ status: 'draft', draftSource: 'mcp' });
    expect(children.every((c) => c.status === 'draft' && c.draftSource === 'mcp')).toBe(true);
  });
});

describe('pack cost and lifecycle', () => {
  it('splits cost by weight, exactly', () => {
    const { db, ctx, set } = world();
    const { pack, children } = createPack(db, ctx, { productId: set.id });
    expect(packCostShares(db, ctx.collectionId, pack.id, 10_000).map((s) => s.amountMinor)).toEqual([3334, 3333, 3333]);
    const [a, b, c] = children.map((x) => x.id) as [string, string, string];
    setCostWeights(db, ctx, pack.id, [
      { itemId: a, costWeight: 2 },
      { itemId: c, costWeight: 0 },
    ]);
    expect(packCostShares(db, ctx.collectionId, pack.id, 10_000)).toEqual([
      { itemId: a, amountMinor: 6667 },
      { itemId: b, amountMinor: 3333 },
      { itemId: c, amountMinor: 0 },
    ]);
    expect(errorCode(() => setCostWeights(db, ctx, pack.id, [{ itemId: pack.id, costWeight: 1 }]))).toBe(
      'validation_failed',
    );
  });

  it('cascades status, trash and restore to the children', () => {
    const { db, ctx, set } = world();
    const { pack, children } = createPack(db, ctx, { productId: set.id });
    changeItemStatus(db, ctx, pack.id, { to: 'sold', version: 1, cascade: true });
    expect(getPack(db, ctx.collectionId, pack.id).children.every((c) => c.status === 'sold')).toBe(true);

    deleteItem(db, ctx, pack.id);
    expect(listItems(db, ctx.collectionId)).toEqual([]);
    expect(errorCode(() => restoreItem(db, ctx, children[0]?.id ?? ''))).toBe('validation_failed');
    restoreItem(db, ctx, pack.id);
    expect(listItems(db, ctx.collectionId)).toHaveLength(4);
  });
});
