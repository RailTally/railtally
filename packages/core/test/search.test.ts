import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  addIdentifier,
  addModification,
  createItem,
  createProduct,
  createReference,
  deleteItem,
  mergeReference,
  reindexCollection,
  restoreItem,
  searchItems,
  updateItem,
  updateProduct,
  updateReference,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function world() {
  const s = setup();
  const kato = createReference(s.db, s.ctx, 'manufacturer', { name: 'Kato' });
  const bnsf = createReference(s.db, s.ctx, 'road_name', {
    name: 'BNSF Railway',
    kind: 'class1',
    reportingMark: 'BNSF',
  });
  const room = createReference(s.db, s.ctx, 'location', { name: 'Basement', kind: 'room' });
  const shelf = createReference(s.db, s.ctx, 'location', { name: 'Shelf A', kind: 'storage', parentId: room.id });
  const sd40 = createProduct(s.db, s.ctx, {
    category: 'locomotive',
    name: 'SD40-2 Mid',
    manufacturerId: kato.id,
    catalogNumber: '176-8521',
    factoryRoadNameId: bnsf.id,
    factoryRoadNumber: '06510',
  }).product;
  const loco = createItem(s.db, s.ctx, { productId: sd40.id, locationId: shelf.id, notes: 'Runs smoothly' });
  const station = createItem(s.db, s.ctx, { category: 'structure', name: 'Brick station' });
  return { ...s, kato, bnsf, room, shelf, sd40, loco, station };
}

const ids = (hits: { itemId: string }[]) => hits.map((h) => h.itemId);

describe('search', () => {
  it('finds items by words: names, maker, road, location path, notes (prefix, any case, accents ignored)', () => {
    const { db, collectionId, loco, station } = world();
    for (const q of ['kato', 'SD40', 'bnsf railway', 'basement', 'shelf', 'smooth', 'run']) {
      expect(ids(searchItems(db, collectionId, q)), q).toEqual([loco.id]);
    }
    expect(ids(searchItems(db, collectionId, 'brick'))).toEqual([station.id]);
    expect(searchItems(db, collectionId, 'kato brick')).toEqual([]);
    expect(searchItems(db, collectionId, '   ')).toEqual([]);
    expect(searchItems(db, collectionId, '"unbalanced')).toEqual([]);
    expect(ids(searchItems(db, collectionId, 'brick - * ()'))).toEqual([station.id]);
    expect(searchItems(db, collectionId, 'NEAR( ^ :')).toEqual([]);
  });

  it('finds items by partial catalog and road numbers in any spelling, ranking code hits first', () => {
    const { db, ctx, collectionId, loco } = world();
    for (const q of ['8521', '176-8521', '1768521', '06510', '6510', '65']) {
      expect(ids(searchItems(db, collectionId, q)), q).toEqual([loco.id]);
    }
    const named = createItem(db, ctx, { category: 'accessory', name: '8521 lookalike' });
    expect(ids(searchItems(db, collectionId, '8521'))).toEqual([loco.id, named.id]);
  });

  it('keeps old road numbers findable after a renumber', () => {
    const { db, ctx, collectionId, loco } = world();
    addModification(db, ctx, [loco.id], { kind: 'renumber', changes: { currentRoadNumber: '7001' } });
    expect(ids(searchItems(db, collectionId, '7001'))).toEqual([loco.id]);
    expect(ids(searchItems(db, collectionId, '06510'))).toEqual([loco.id]);
  });

  it('follows edits: item notes, tags, product changes, barcodes, reference renames and merges', () => {
    const { db, ctx, collectionId, loco, sd40, kato, shelf } = world();
    const tag = createReference(db, ctx, 'tag', { name: 'Weathered' });
    updateItem(db, ctx, loco.id, { version: 1, notes: 'Needs couplers', tagIds: [tag.id] });
    expect(ids(searchItems(db, collectionId, 'couplers weathered'))).toEqual([loco.id]);
    expect(searchItems(db, collectionId, 'smoothly')).toEqual([]);

    updateProduct(db, ctx, sd40.id, { version: 1, name: 'SD40-2 Snoot' });
    expect(ids(searchItems(db, collectionId, 'snoot'))).toEqual([loco.id]);
    addIdentifier(db, ctx, sd40.id, { kind: 'upc', value: '012345678905' });
    expect(ids(searchItems(db, collectionId, '12345678905'))).toEqual([loco.id]);

    updateReference(db, ctx, 'location', shelf.id, { version: 1, name: 'Cabinet 3' });
    expect(ids(searchItems(db, collectionId, 'cabinet'))).toEqual([loco.id]);
    const katoDupe = createReference(db, ctx, 'manufacturer', { name: 'Sekisui Kinzoku' });
    mergeReference(db, ctx, 'manufacturer', kato.id, katoDupe.id);
    expect(ids(searchItems(db, collectionId, 'sekisui'))).toEqual([loco.id]);
  });

  it('drops trashed items, filters by status, and can rebuild a collection from scratch', () => {
    const { db, ctx, collectionId, loco, station } = world();
    deleteItem(db, ctx, station.id);
    expect(searchItems(db, collectionId, 'brick')).toEqual([]);
    restoreItem(db, ctx, station.id);
    expect(ids(searchItems(db, collectionId, 'brick'))).toEqual([station.id]);
    expect(searchItems(db, collectionId, 'kato', { status: ['wishlist'] })).toEqual([]);

    db.run(sql`delete from search_index`);
    db.run(sql`delete from search_codes`);
    expect(searchItems(db, collectionId, 'kato')).toEqual([]);
    reindexCollection(db, collectionId);
    expect(ids(searchItems(db, collectionId, 'kato'))).toEqual([loco.id]);
  });
});
