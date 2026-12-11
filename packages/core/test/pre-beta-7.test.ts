// Core data fixes from the pre-beta review (item 7, 2026-12-11).

import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  addModification,
  applyTransferPackage,
  buildTransferPackage,
  CoreError,
  createItem,
  createOrder,
  createPack,
  createProduct,
  createReference,
  createSet,
  deleteItem,
  deleteReference,
  getItem,
  getItemSale,
  getOrder,
  getProduct,
  getSet,
  INCLUDE_ALL,
  itemCost,
  kindDef,
  listTrackLots,
  mergeReference,
  parseTransferPackage,
  receiveItems,
  recordSale,
  removeModification,
  restoreItem,
  spendingReport,
  undoLastMovement,
  updateOrder,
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

describe('7a: cancelled orders never count', () => {
  it("a cancelled purchase isn't what an item cost; its own price paid is, in cost and spending", () => {
    const { db, ctx, collectionId } = setup();
    const item = createItem(db, ctx, {
      category: 'rolling_stock',
      acquired: { on: '2026-05-01', precision: 'day' },
      pricePaid: { amountMinor: 4500, currency: 'USD' },
    });
    createOrder(db, ctx, {
      orderedOn: '2026-04-01',
      currency: 'USD',
      status: 'cancelled',
      lines: [{ kind: 'item', itemId: item.id, unitPriceMinor: 9900 }],
    });
    expect(itemCost(db, collectionId, item.id)).toMatchObject({ totalMinor: 4500 });
    expect(spendingReport(db, collectionId).years.find((y) => y.year === 2026)).toMatchObject({ itemsMinor: 4500 });
  });

  it('a cancelled purchase frees its items for another, and is refused reopening while they are on it', () => {
    const { db, ctx, collectionId } = setup();
    const item = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    const first = createOrder(db, ctx, {
      orderedOn: '2026-04-01',
      currency: 'USD',
      lines: [{ kind: 'item', itemId: item.id, unitPriceMinor: 30_000 }],
    });
    const cancelled = updateOrder(db, ctx, first.id, { version: first.version, status: 'cancelled' });
    // Ordered again at another shop.
    createOrder(db, ctx, {
      orderedOn: '2026-05-01',
      currency: 'USD',
      lines: [{ kind: 'item', itemId: item.id, unitPriceMinor: 28_000 }],
    });
    expect(itemCost(db, collectionId, item.id)).toMatchObject({ totalMinor: 28_000 });
    expect(errorCode(() => updateOrder(db, ctx, first.id, { version: cancelled.version, status: 'open' }))).toBe(
      'validation_failed',
    );
  });

  it('shows the live sale, never a cancelled one', () => {
    const { db, ctx, collectionId } = setup();
    const item = createItem(db, ctx, { category: 'rolling_stock' });
    const sale = recordSale(db, ctx, { orderedOn: '2026-06-01', lines: [{ itemId: item.id, priceMinor: 1000 }] });
    updateOrder(db, ctx, sale.id, { version: sale.version, status: 'cancelled' });
    expect(getItemSale(db, collectionId, item.id)).toBeNull();
    const again = recordSale(db, ctx, { orderedOn: '2026-07-01', lines: [{ itemId: item.id, priceMinor: 2000 }] });
    expect(getItemSale(db, collectionId, item.id)).toMatchObject({ orderId: again.id, priceMinor: 2000 });
  });

  it("a pack sold after a child's own sale was cancelled still counts that child in its cost", () => {
    const { db, ctx, collectionId } = setup();
    const { pack, children } = createPack(db, ctx, {
      name: 'Set',
      children: [{ category: 'rolling_stock' }, { category: 'rolling_stock' }],
    });
    createOrder(db, ctx, {
      orderedOn: '2026-01-01',
      currency: 'USD',
      lines: [{ kind: 'item', itemId: pack.id, unitPriceMinor: 10_000 }],
    });
    const childSale = recordSale(db, ctx, {
      orderedOn: '2026-02-01',
      lines: [{ itemId: children[0]?.id ?? '', priceMinor: 6000 }],
    });
    updateOrder(db, ctx, childSale.id, { version: childSale.version, status: 'cancelled' });
    const packSale = recordSale(db, ctx, { orderedOn: '2026-03-01', lines: [{ itemId: pack.id, priceMinor: 12_000 }] });
    // The whole pack (both children) cost 10,000: the gain is 2,000, not 7,000.
    expect(getOrder(db, collectionId, packSale.id).lines[0]?.gainMinor).toBe(2000);
  });
});

function withSet() {
  const t = setup();
  const kato = createReference(t.db, t.ctx, 'manufacturer', { name: 'Kato' });
  const set = createSet(t.db, t.ctx, {
    product: { name: 'Starter set', manufacturerId: kato.id, catalogNumber: '106-0001' },
    contents: [
      { category: 'locomotive', name: 'P42' },
      { category: 'track', name: 'Unitrack curve', catalogNumber: '20-120', quantity: 12 },
    ],
    item: { status: 'owned' },
  });
  return { ...t, set };
}

describe("7b: a set's track", () => {
  it("can't be put back by Undo after the set took it back (it would count twice on restore)", () => {
    const w = withSet();
    deleteItem(w.db, w.ctx, w.set.pack.id);
    const lot = listTrackLots(w.db, w.collectionId)[0];
    expect(lot?.totalPieces).toBe(0);
    expect(errorCode(() => undoLastMovement(w.db, w.ctx, lot?.itemId ?? ''))).toBe('validation_failed');
    restoreItem(w.db, w.ctx, w.set.pack.id);
    expect(listTrackLots(w.db, w.collectionId).map((l) => l.totalPieces)).toEqual([12]);
  });

  it("moved to another collection, is added to that collection's Track page", () => {
    const w = withSet();
    const pkg = parseTransferPackage(
      JSON.parse(
        JSON.stringify(
          buildTransferPackage(w.db, w.collectionId, [w.set.pack.id], { mode: 'copy', include: INCLUDE_ALL }),
        ),
      ),
    );
    const other = setup();
    const result = applyTransferPackage(other.db, other.ctx, pkg, () => null);
    const copy = result.itemIds[0] ?? '';
    expect(listTrackLots(other.db, other.collectionId).map((l) => l.totalPieces)).toEqual([12]);
    expect(getSet(other.db, other.collectionId, copy).trackAdded).toBe(true);
    // And trashing it there takes back what was added there, no more.
    deleteItem(other.db, other.ctx, copy);
    expect(listTrackLots(other.db, other.collectionId).map((l) => l.totalPieces)).toEqual([0]);
  });
});

describe('7c: a set arriving', () => {
  function preorderedSet() {
    const t = setup();
    const shelf = createReference(t.db, t.ctx, 'location', { name: 'Shelf', kind: 'storage' });
    const set = createSet(t.db, t.ctx, {
      product: { name: 'Coach set' },
      contents: [
        { category: 'rolling_stock', name: 'Coach A' },
        { category: 'rolling_stock', name: 'Coach B' },
      ],
      item: { status: 'preordered' },
    });
    return { ...t, shelf, set };
  }

  it('gives its items the arrival date and place', () => {
    const w = preorderedSet();
    receiveItems(w.db, w.ctx, { itemIds: [w.set.pack.id], receivedOn: '2026-12-01', locationId: w.shelf.id });
    for (const c of w.set.children) {
      expect(getItem(w.db, w.collectionId, c.id)).toMatchObject({
        status: 'owned',
        acquiredOn: '2026-12-01',
        locationId: w.shelf.id,
      });
    }
  });

  it('can be marked arrived together with one of its items', () => {
    const w = preorderedSet();
    const child = w.set.children[0]?.id ?? '';
    receiveItems(w.db, w.ctx, { itemIds: [w.set.pack.id, child], receivedOn: '2026-12-01' });
    expect(getItem(w.db, w.collectionId, child)).toMatchObject({ status: 'owned', acquiredOn: '2026-12-01' });
    expect(getItem(w.db, w.collectionId, w.set.pack.id).status).toBe('owned');
  });
});

describe('7d: removing a modification puts back only live list entries', () => {
  function repainted() {
    const t = setup();
    const road = (name: string, mark: string) =>
      createReference(t.db, t.ctx, 'road_name', { name, reportingMark: mark, kind: 'class1' });
    const old = road('Penn Central', 'PC');
    const next = road('Conrail', 'CR');
    const item = createItem(t.db, t.ctx, { category: 'locomotive', status: 'owned', deliveredRoadNameId: old.id });
    const [mod] = addModification(t.db, t.ctx, [item.id], {
      kind: 'repaint',
      changes: { currentRoadNameId: next.id },
    });
    return { ...t, road, old, next, item, modId: mod?.id ?? '' };
  }

  it('follows a merge to the entry that survived', () => {
    const w = repainted();
    const kept = w.road('Penn Central Transportation', 'PCT');
    mergeReference(w.db, w.ctx, 'road_name', w.old.id, kept.id);
    removeModification(w.db, w.ctx, w.modId);
    expect(getItem(w.db, w.collectionId, w.item.id).currentRoadNameId).toBe(kept.id);
  });

  it('follows a merge of what it wrote, too', () => {
    const w = repainted();
    const kept = w.road('Consolidated Rail', 'CRC');
    mergeReference(w.db, w.ctx, 'road_name', w.next.id, kept.id);
    removeModification(w.db, w.ctx, w.modId);
    expect(getItem(w.db, w.collectionId, w.item.id).currentRoadNameId).toBe(w.old.id);
  });

  it('refuses while what it replaced is in the trash', () => {
    const w = repainted();
    deleteReference(w.db, w.ctx, 'road_name', w.old.id);
    expect(errorCode(() => removeModification(w.db, w.ctx, w.modId))).toBe('validation_failed');
    expect(getItem(w.db, w.collectionId, w.item.id).currentRoadNameId).toBe(w.next.id);
  });
});

describe('7e: a transfer matches list and catalog entries that fit', () => {
  const copyTo = (from: ReturnType<typeof setup>, itemIds: string[], to: ReturnType<typeof setup>) =>
    applyTransferPackage(
      to.db,
      to.ctx,
      parseTransferPackage(
        JSON.parse(
          JSON.stringify(
            buildTransferPackage(from.db, from.collectionId, itemIds, { mode: 'copy', include: INCLUDE_ALL }),
          ),
        ),
      ),
      () => null,
    );
  const seedKey = (t: ReturnType<typeof setup>, id: string, key: string) => {
    const table = kindDef('road_name').table as unknown as { id: never; globalKey: never };
    t.db
      .update(kindDef('road_name').table)
      .set({ globalKey: key } as never)
      .where(eq(table.id, id as never))
      .run();
  };

  it('uses the entry a seed entry was merged into, never the merged one', () => {
    const from = setup();
    const pc = createReference(from.db, from.ctx, 'road_name', {
      name: 'Penn Central',
      reportingMark: 'PC',
      kind: 'class1',
    });
    seedKey(from, pc.id, 'road:test-pc');
    const item = createItem(from.db, from.ctx, { category: 'locomotive', deliveredRoadNameId: pc.id });

    const to = setup();
    const theirs = createReference(to.db, to.ctx, 'road_name', {
      name: 'Penn Central',
      reportingMark: 'PC',
      kind: 'class1',
    });
    seedKey(to, theirs.id, 'road:test-pc');
    const kept = createReference(to.db, to.ctx, 'road_name', {
      name: 'Penn Central Co.',
      reportingMark: 'PCC',
      kind: 'class1',
    });
    mergeReference(to.db, to.ctx, 'road_name', theirs.id, kept.id);

    const [copy] = copyTo(from, [item.id], to).itemIds;
    expect(getItem(to.db, to.collectionId, copy ?? '').deliveredRoadNameId).toBe(kept.id);
  });

  it('copies a catalog entry whose number the maker also used for another kind of thing', () => {
    const from = setup();
    const kato = createReference(from.db, from.ctx, 'manufacturer', { name: 'Kato' });
    const { product } = createProduct(from.db, from.ctx, {
      category: 'rolling_stock',
      name: 'Coach',
      manufacturerId: kato.id,
      catalogNumber: '106-0001',
    });
    const item = createItem(from.db, from.ctx, { category: 'rolling_stock', productId: product.id });

    const to = setup();
    const theirKato = createReference(to.db, to.ctx, 'manufacturer', { name: 'Kato' });
    createProduct(to.db, to.ctx, {
      category: 'locomotive',
      name: 'Loco',
      manufacturerId: theirKato.id,
      catalogNumber: '106-0001',
    });

    const [copy] = copyTo(from, [item.id], to).itemIds;
    const copied = getItem(to.db, to.collectionId, copy ?? '');
    expect(copied.category).toBe('rolling_stock');
    expect(getProduct(to.db, to.collectionId, copied.productId ?? '')).toMatchObject({
      name: 'Coach',
      category: 'rolling_stock',
    });
  });
});
