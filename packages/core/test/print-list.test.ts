// Printed lists (PL1): rows in road order by default, no money unless prices are ticked.
import { afterEach, describe, expect, it } from 'vitest';
import { createItem, createPack, createReference, initials, printList } from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const price = (amountMinor: number) => ({ amountMinor, currency: 'USD' });

function collection() {
  const s = setup();
  const { db, ctx } = s;
  const bn = createReference(db, ctx, 'road_name', { name: 'Burlington Northern', kind: 'class1' });
  const at = createReference(db, ctx, 'road_name', { name: 'Atchison Topeka', kind: 'class1' });
  const car = (name: string, roadId: string | null, number: string | null, extra = {}) =>
    createItem(db, ctx, {
      category: 'rolling_stock',
      name,
      status: 'owned',
      currentRoadNameId: roadId,
      currentRoadNumber: number,
      ...extra,
    });
  const a = car('Hopper', bn.id, '1200', { costStatus: 'paid', pricePaid: price(4500) });
  const b = car('Boxcar', bn.id, '300');
  const c = car('Tank car', at.id, '99');
  const d = car('Caboose', null, null);
  const w = createItem(db, ctx, {
    category: 'rolling_stock',
    name: 'Reefer',
    status: 'wishlist',
    wishlistMaxPrice: price(4000),
    currentRoadNameId: at.id,
    currentRoadNumber: '5',
  });
  return { ...s, a, b, c, d, w };
}

describe('printed lists', () => {
  it('orders by road name and number, roadless items last, grouped by road', () => {
    const { db, collectionId, a, b, c, d, w } = collection();
    const list = printList(db, collectionId, {});
    expect(list.rows.map((r) => r.itemId)).toEqual([w.id, c.id, b.id, a.id, d.id]);
    expect(list.rows.map((r) => r.group)).toEqual([
      'Atchison Topeka',
      'Atchison Topeka',
      'Burlington Northern',
      'Burlington Northern',
      '',
    ]);
  });

  it('keeps the screen order when asked, and filters like the list', () => {
    const { db, collectionId, a, b, c, d } = collection();
    const list = printList(db, collectionId, { order: 'screen', statuses: ['owned'], ids: [d.id, a.id, c.id] });
    expect(list.rows.map((r) => r.itemId)).toEqual([d.id, a.id, c.id, b.id]);
  });

  it('prints a preordered set as one row on the Preordered tab, and its pieces elsewhere', () => {
    const { db, ctx, collectionId } = collection();
    const { pack, children } = createPack(db, ctx, {
      category: 'rolling_stock',
      name: 'Coal set',
      status: 'preordered',
      children: [
        { category: 'rolling_stock', name: 'Hopper A' },
        { category: 'rolling_stock', name: 'Hopper B' },
      ],
    });
    const solo = createItem(db, ctx, { category: 'rolling_stock', name: 'Tank', status: 'preordered' });
    const preordered = printList(db, collectionId, {
      order: 'screen',
      statuses: ['preordered'],
      ids: [solo.id, pack.id],
    });
    expect(preordered.rows.map((r) => r.itemId)).toEqual([solo.id, pack.id]);
    const all = printList(db, collectionId, { statuses: ['preordered', 'owned'] }).rows.map((r) => r.itemId);
    expect(all).not.toContain(pack.id);
    expect(all).toEqual(expect.arrayContaining(children.map((c) => c.id)));
  });

  it('leaves out every amount of money unless prices are ticked', () => {
    const { db, collectionId, a, w } = collection();
    const off = printList(db, collectionId, {
      layout: 'table',
      columns: ['displayName', 'maxPrice', 'road', 'asking'],
    });
    expect(off.columns).toEqual(['displayName', 'road']);
    const offA = off.rows.find((r) => r.itemId === a.id)?.summary;
    expect(offA).toMatchObject({ pricePaidMinor: null, pricing: null });
    expect(off.rows.find((r) => r.itemId === w.id)?.summary.wishlistMaxPriceMinor).toBeNull();

    const on = printList(db, collectionId, { layout: 'table', prices: true, columns: ['displayName', 'road'] });
    expect(on.columns).toEqual(['displayName', 'road', 'cost', 'value']);
    expect(on.rows.find((r) => r.itemId === a.id)?.summary.pricing?.costMinor).toBe(4500);
    expect(on.rows.find((r) => r.itemId === w.id)?.summary.wishlistMaxPriceMinor).toBe(4000);
  });

  it('refuses unknown options', () => {
    const { db, collectionId } = collection();
    expect(() => printList(db, collectionId, { layout: 'poster' })).toThrow();
    expect(() => printList(db, collectionId, { columns: ['secret'] })).toThrow();
  });

  it('makes initials from an owner name', () => {
    expect(initials('Pat Example')).toBe('PE');
    expect(initials('pat')).toBe('PA');
    expect(initials('  ')).toBeNull();
  });
});
