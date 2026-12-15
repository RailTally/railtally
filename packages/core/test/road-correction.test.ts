import { afterEach, describe, expect, it } from 'vitest';
import {
  addModification,
  createItem,
  createProduct,
  createReference,
  deleteItem,
  getItem,
  getProduct,
  itemHistory,
  listModifications,
  mergeReference,
  removeModification,
  searchItems,
  updateProduct,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

// W20 (the maintainer, 2026-12-14): a corrected catalog road name/number/mark reaches the items that
// still show the old one, and leaves an item's own values alone.
function world() {
  const s = setup();
  const bli = createReference(s.db, s.ctx, 'manufacturer', { name: 'Broadway Limited' });
  const usmc = createReference(s.db, s.ctx, 'road_name', { name: 'United States Marine Corps', kind: 'fictional' });
  const usn = createReference(s.db, s.ctx, 'road_name', { name: 'United States Navy', kind: 'fictional' });
  const { product } = createProduct(s.db, s.ctx, {
    category: 'locomotive',
    name: 'EMD SD40-2',
    manufacturerId: bli.id,
    catalogNumber: '9475',
    factoryRoadNameId: usmc.id,
    factoryRoadNumber: '9475',
  });
  const add = (extra: Record<string, unknown> = {}) =>
    createItem(s.db, s.ctx, { productId: product.id, status: 'owned', ...extra });
  return { ...s, product, usmc, usn, add };
}

describe('correcting a catalog entry road number', () => {
  it('carries the new number to an item still showing the old one, with history', () => {
    const w = world();
    const item = w.add();
    expect(item).toMatchObject({ deliveredRoadNumber: '9475', currentRoadNumber: '9475' });

    const res = updateProduct(w.db, w.ctx, w.product.id, { version: w.product.version, factoryRoadNumber: '0701' });
    expect(res.correctedItemIds).toEqual([item.id]);

    const after = getItem(w.db, w.collectionId, item.id);
    expect(after).toMatchObject({
      deliveredRoadNumber: '0701',
      deliveredRoadNumberNorm: '0701',
      currentRoadNumber: '0701',
      currentRoadNumberNorm: '0701',
      currentRoadNameId: w.usmc.id,
      version: item.version + 1,
    });
    const [latest] = itemHistory(w.db, w.collectionId, item.id);
    expect(latest?.title).toBe('Corrected from the catalog entry');
    expect(latest?.lines.join('\n')).toContain('9475');
    expect(latest?.lines.join('\n')).toContain('0701');
    // Search finds it by the new number.
    expect(searchItems(w.db, w.collectionId, '0701').map((h) => h.itemId)).toContain(item.id);
  });

  it('keeps a renumbered item current number and corrects only what it was delivered as', () => {
    const w = world();
    const item = w.add();
    addModification(w.db, w.ctx, [item.id], { kind: 'renumber', changes: { currentRoadNumber: '9476' } });
    updateProduct(w.db, w.ctx, w.product.id, { version: w.product.version, factoryRoadNumber: '701' });
    expect(getItem(w.db, w.collectionId, item.id)).toMatchObject({
      deliveredRoadNumber: '701',
      currentRoadNumber: '9476',
    });
  });

  it('removing a renumbering after the fix puts back the corrected number, not the typo', () => {
    const w = world();
    const item = w.add();
    const [mod] = addModification(w.db, w.ctx, [item.id], { kind: 'renumber', changes: { currentRoadNumber: '9476' } });
    updateProduct(w.db, w.ctx, w.product.id, { version: w.product.version, factoryRoadNumber: '701' });
    expect(listModifications(w.db, w.collectionId, item.id)[0]?.changes).toEqual([
      { field: 'current_road_number', before: '701', after: '9476' },
    ]);
    removeModification(w.db, w.ctx, mod?.id ?? '');
    expect(getItem(w.db, w.collectionId, item.id)).toMatchObject({
      deliveredRoadNumber: '701',
      currentRoadNumber: '701',
      currentRoadNumberNorm: '701',
    });
  });

  it('keeps a deliberate renumbering back to the old number', () => {
    const w = world();
    const item = w.add();
    const renumber = (n: string) =>
      addModification(w.db, w.ctx, [item.id], { kind: 'renumber', changes: { currentRoadNumber: n } })[0];
    renumber('9476');
    renumber('9475');
    const last = renumber('9477');
    updateProduct(w.db, w.ctx, w.product.id, { version: w.product.version, factoryRoadNumber: '701' });
    expect(listModifications(w.db, w.collectionId, item.id).flatMap((m) => m.changes)).toEqual(
      expect.arrayContaining([
        { field: 'current_road_number', before: '701', after: '9476' },
        { field: 'current_road_number', before: '9476', after: '9475' },
        { field: 'current_road_number', before: '9475', after: '9477' },
      ]),
    );
    removeModification(w.db, w.ctx, last?.id ?? '');
    expect(getItem(w.db, w.collectionId, item.id).currentRoadNumber).toBe('9475');
  });

  it('leaves an item typed in with its own delivered values alone', () => {
    const w = world();
    const used = w.add({ deliveredRoadNumber: '700', currentRoadNumber: '700' });
    const res = updateProduct(w.db, w.ctx, w.product.id, { version: w.product.version, factoryRoadNumber: '701' });
    expect(res.correctedItemIds).toEqual([]);
    expect(getItem(w.db, w.collectionId, used.id)).toMatchObject({
      deliveredRoadNumber: '700',
      currentRoadNumber: '700',
      version: used.version,
    });
  });

  it('carries a road name fix field by field, and to trashed items', () => {
    const w = world();
    const item = w.add();
    const renumbered = w.add();
    addModification(w.db, w.ctx, [renumbered.id], { kind: 'renumber', changes: { currentRoadNumber: '9476' } });
    const trashed = w.add();
    deleteItem(w.db, w.ctx, trashed.id);

    updateProduct(w.db, w.ctx, w.product.id, { version: w.product.version, factoryRoadNameId: w.usn.id });
    expect(getItem(w.db, w.collectionId, item.id)).toMatchObject({
      deliveredRoadNameId: w.usn.id,
      currentRoadNameId: w.usn.id,
    });
    // Renumbered, not relettered: the road name still follows.
    expect(getItem(w.db, w.collectionId, renumbered.id)).toMatchObject({
      currentRoadNameId: w.usn.id,
      currentRoadNumber: '9476',
    });
    expect(getItem(w.db, w.collectionId, trashed.id)).toMatchObject({
      deliveredRoadNameId: w.usn.id,
    });
  });

  it('fixes a relettering recorded before a road name merge (review T3)', () => {
    const w = world();
    const item = w.add();
    const csx = createReference(w.db, w.ctx, 'road_name', { name: 'CSX', kind: 'fictional' });
    const marines = createReference(w.db, w.ctx, 'road_name', { name: 'USMC (my spelling)', kind: 'fictional' });
    addModification(w.db, w.ctx, [item.id], { kind: 'repaint', changes: { currentRoadNameId: csx.id } });
    // The catalog entry's road is folded into another entry: the relettering still names the old one.
    mergeReference(w.db, w.ctx, 'road_name', w.usmc.id, marines.id);
    const product = getProduct(w.db, w.collectionId, w.product.id);
    expect(product.factoryRoadNameId).toBe(marines.id);
    updateProduct(w.db, w.ctx, w.product.id, { version: product.version, factoryRoadNameId: w.usn.id });
    expect(getItem(w.db, w.collectionId, item.id)).toMatchObject({
      deliveredRoadNameId: w.usn.id,
      currentRoadNameId: csx.id,
    });
    const [mod] = listModifications(w.db, w.collectionId, item.id);
    removeModification(w.db, w.ctx, mod?.id ?? '');
    expect(getItem(w.db, w.collectionId, item.id).currentRoadNameId).toBe(w.usn.id);
  });

  it('touches no item when other catalog facts change', () => {
    const w = world();
    const item = w.add();
    const res = updateProduct(w.db, w.ctx, w.product.id, { version: w.product.version, name: 'SD40-2 (late)' });
    expect(res.correctedItemIds).toEqual([]);
    expect(getItem(w.db, w.collectionId, item.id).version).toBe(item.version);
    expect(getProduct(w.db, w.collectionId, w.product.id).name).toBe('SD40-2 (late)');
  });
});
