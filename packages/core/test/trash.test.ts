import { afterEach, describe, expect, it } from 'vitest';
import {
  addIdentifier,
  CoreError,
  createItem,
  createPack,
  createProduct,
  createReference,
  deleteItem,
  deleteProduct,
  deleteReference,
  listAudit,
  listItems,
  listTrash,
  mergeReference,
  removeIdentifier,
  restoreFromTrash,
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

describe('trash', () => {
  it('lists trashed items, products and reference entries together, packs with their children folded in', () => {
    const { db, ctx } = setup();
    const station = createProduct(db, ctx, { category: 'structure', name: 'Station' }).product;
    const item = createItem(db, ctx, { productId: station.id });
    const { pack } = createPack(db, ctx, {
      name: 'Lot',
      children: [{ category: 'rolling_stock', quantity: 2 }],
    });
    const kato = createReference(db, ctx, 'manufacturer', { name: 'Kato' });
    const tag = createReference(db, ctx, 'tag', { name: 'Old' });
    const keep = createReference(db, ctx, 'tag', { name: 'Keep' });
    const merged = createReference(db, ctx, 'tag', { name: 'Merged' });

    deleteItem(db, ctx, item.id);
    deleteItem(db, ctx, pack.id);
    deleteProduct(db, ctx, station.id);
    deleteReference(db, ctx, 'manufacturer', kato.id);
    deleteReference(db, ctx, 'tag', tag.id);
    mergeReference(db, ctx, 'tag', merged.id, keep.id);

    const trash = listTrash(db, ctx.collectionId);
    expect(trash.map((t) => [t.type, t.name]).sort()).toEqual([
      ['item', 'Lot'],
      ['item', 'Station'],
      ['manufacturer', 'Kato'],
      ['product', 'Station'],
      ['tag', 'Old'],
    ]);
    expect(trash.find((t) => t.id === pack.id)?.childCount).toBe(2);

    restoreFromTrash(db, ctx, 'item', pack.id);
    restoreFromTrash(db, ctx, 'tag', tag.id);
    expect(listItems(db, ctx.collectionId)).toHaveLength(3);
    expect(listTrash(db, ctx.collectionId)).toHaveLength(3);
    expect(errorCode(() => restoreFromTrash(db, ctx, 'spaceship', 'x'))).toBe('validation_failed');
  });
});

describe('audit history', () => {
  it('records identifier changes and pages newest first', () => {
    const { db, ctx } = setup();
    const p = createProduct(db, ctx, { category: 'locomotive', name: 'GP38-2' }).product;
    const { identifier } = addIdentifier(db, ctx, p.id, { kind: 'upc', value: '012345678905' });
    removeIdentifier(db, ctx, p.id, identifier.id);

    const history = listAudit(db, ctx.collectionId, { targetType: 'products', targetId: p.id });
    expect(history.map((h) => [h.action, h.changes])).toEqual([
      ['update', { 'identifier.upc': ['012345678905', null] }],
      ['update', { 'identifier.upc': [null, '012345678905'] }],
      ['create', { name: [null, 'GP38-2'] }],
    ]);
    expect(listAudit(db, ctx.collectionId, { limit: 1 })).toHaveLength(1);
    const oldest = history.at(-1)?.occurredAt ?? 0;
    expect(listAudit(db, ctx.collectionId, { targetId: p.id, before: oldest })).toEqual([]);
  });

  it('pages on time and id, so entries in the same millisecond are not skipped', () => {
    const { db, ctx } = setup();
    // A pack writes several entries at once; force them all into one millisecond.
    createPack(db, ctx, { name: 'Lot', children: [{ category: 'rolling_stock', quantity: 3 }] });
    db.$client.prepare('UPDATE audit_log SET occurred_at = 1000').run();
    const all = listAudit(db, ctx.collectionId);
    expect(all.length).toBeGreaterThan(2);

    const seen: string[] = [];
    let page = listAudit(db, ctx.collectionId, { limit: 2 });
    while (page.length > 0) {
      seen.push(...page.map((r) => r.id));
      const last = page.at(-1);
      if (!last) break;
      page = listAudit(db, ctx.collectionId, { limit: 2, before: last.occurredAt, beforeId: last.id });
    }
    expect(seen).toEqual(all.map((r) => r.id));
  });
});
