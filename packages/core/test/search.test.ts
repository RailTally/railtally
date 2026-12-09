import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addIdentifier,
  addModification,
  createItem,
  createProduct,
  createReference,
  deleteItem,
  listItems,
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

describe('search with list filters (Codex adversarial review 2026-12-09, batch 7)', () => {
  it('finds a match the filters ask for even when more than 500 other items match first', () => {
    let now = 1_800_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => {
      now += 1000;
      return now;
    });
    const { db, ctx, collectionId } = setup();
    // The oldest match: ranked last among 521.
    const loco = createItem(db, ctx, { category: 'locomotive', name: 'Zephyrine boxcar mover' });
    for (let i = 0; i < 520; i++) createItem(db, ctx, { category: 'rolling_stock', name: `Zephyrine boxcar ${i}` });
    const found = listItems(db, collectionId, { q: 'zephyrine', category: 'locomotive' });
    expect(found.map((i) => i.id)).toEqual([loco.id]);
    vi.restoreAllMocks();
  });
});

describe('a search index update that fails (Codex adversarial reviews 2026-12-09, batch 7)', () => {
  it('saves the edit, keeps the old rows, and the next search catches up from what the database remembers', () => {
    const { db, ctx, collectionId } = setup();
    const car = createItem(db, ctx, { category: 'rolling_stock', name: 'Quillfeather hopper' });
    db.run(sql`alter table search_codes rename to search_codes_away`);
    // Saved and reported as saved: a repeat of a create must not make a second item.
    const edited = updateItem(db, ctx, car.id, { version: car.version, name: 'Marrowbrook tanker' });
    expect(edited.name).toBe('Marrowbrook tanker');
    const made = createItem(db, ctx, { category: 'rolling_stock', name: 'Thistledown gondola' });
    db.run(sql`alter table search_codes_away rename to search_codes`);
    // Remembered in the database, so a restart in between wouldn't lose it.
    expect(
      db.all<{ item_id: string }>(sql`select item_id from search_pending order by item_id`).map((r) => r.item_id),
    ).toEqual([car.id, made.id].sort());
    expect(searchItems(db, collectionId, 'marrowbrook').map((h) => h.itemId)).toEqual([car.id]);
    expect(searchItems(db, collectionId, 'quillfeather')).toEqual([]);
    expect(searchItems(db, collectionId, 'thistledown').map((h) => h.itemId)).toEqual([made.id]);
    expect(db.all(sql`select * from search_pending`)).toEqual([]);
  });

  it('a whole-collection rebuild that fails keeps the old rows and is redone at the next search', () => {
    const { db, ctx, collectionId } = setup();
    const car = createItem(db, ctx, { category: 'rolling_stock', name: 'Quillfeather hopper' });
    db.run(sql`alter table search_codes rename to search_codes_away`);
    reindexCollection(db, collectionId);
    db.run(sql`alter table search_codes_away rename to search_codes`);
    // Each item queued on its own, so one that keeps failing can't hold back the rest.
    expect(db.all<{ item_id: string }>(sql`select item_id from search_pending`)).toEqual([{ item_id: car.id }]);
    expect(searchItems(db, collectionId, 'quillfeather').map((h) => h.itemId)).toEqual([car.id]);
    expect(db.all(sql`select * from search_pending`)).toEqual([]);
  });
});
