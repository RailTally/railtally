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

  it('leaves the modification records as they were (2026-12-18)', () => {
    const w = world();
    const item = w.add();
    const [mod] = addModification(w.db, w.ctx, [item.id], { kind: 'renumber', changes: { currentRoadNumber: '9476' } });
    const before = listModifications(w.db, w.collectionId, item.id);
    updateProduct(w.db, w.ctx, w.product.id, { version: w.product.version, factoryRoadNumber: '701' });
    const after = listModifications(w.db, w.collectionId, item.id);
    expect(after[0]?.changes).toEqual([{ field: 'current_road_number', before: '9475', after: '9476' }]);
    expect(after[0]?.version).toBe(before[0]?.version);
    // Removing it puts back what it recorded.
    removeModification(w.db, w.ctx, mod?.id ?? '');
    expect(getItem(w.db, w.collectionId, item.id)).toMatchObject({
      deliveredRoadNumber: '701',
      currentRoadNumber: '9475',
    });
  });

  it('keeps all current values when a modification changed only some of them', () => {
    const w = world();
    const item = w.add();
    addModification(w.db, w.ctx, [item.id], { kind: 'renumber', changes: { currentRoadNumber: '9476' } });
    updateProduct(w.db, w.ctx, w.product.id, { version: w.product.version, factoryRoadNameId: w.usn.id });
    expect(getItem(w.db, w.collectionId, item.id)).toMatchObject({
      deliveredRoadNameId: w.usn.id,
      currentRoadNameId: w.usmc.id,
    });
  });

  it('keeps a deliberate renumbering back to the old number', () => {
    const w = world();
    const item = w.add();
    const renumber = (n: string) =>
      addModification(w.db, w.ctx, [item.id], { kind: 'renumber', changes: { currentRoadNumber: n } })[0];
    renumber('9476');
    renumber('9475');
    renumber('9477');
    const mods = () => listModifications(w.db, w.collectionId, item.id).flatMap((m) => m.changes);
    const recorded = mods();
    updateProduct(w.db, w.ctx, w.product.id, { version: w.product.version, factoryRoadNumber: '701' });
    expect(mods()).toEqual(recorded);
    expect(getItem(w.db, w.collectionId, item.id).currentRoadNumber).toBe('9477');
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
    // Renumbered: all of its current values stay (2026-12-18).
    expect(getItem(w.db, w.collectionId, renumbered.id)).toMatchObject({
      currentRoadNameId: w.usmc.id,
      currentRoadNumber: '9476',
    });
    expect(getItem(w.db, w.collectionId, trashed.id)).toMatchObject({
      deliveredRoadNameId: w.usn.id,
    });
  });

  it('keeps a relettering as recorded when the catalog road is corrected', () => {
    const w = world();
    const item = w.add();
    const csx = createReference(w.db, w.ctx, 'road_name', { name: 'CSX', kind: 'fictional' });
    addModification(w.db, w.ctx, [item.id], { kind: 'repaint', changes: { currentRoadNameId: csx.id } });
    const recorded = listModifications(w.db, w.collectionId, item.id)[0]?.changes;
    updateProduct(w.db, w.ctx, w.product.id, { version: w.product.version, factoryRoadNameId: w.usn.id });
    expect(getItem(w.db, w.collectionId, item.id)).toMatchObject({
      deliveredRoadNameId: w.usn.id,
      currentRoadNameId: csx.id,
    });
    expect(listModifications(w.db, w.collectionId, item.id)[0]?.changes).toEqual(recorded);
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
