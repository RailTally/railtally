import { newId } from '@railtally/db/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { applyClientOp, createItem, createReference, getItem, getProduct, listItems } from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function world() {
  const t = setup();
  const kato = createReference(t.db, t.ctx, 'manufacturer', { name: 'Kato', aliases: ['Kato USA'] });
  const ns = createReference(t.db, t.ctx, 'road_name', {
    name: 'Norfolk Southern',
    reportingMark: 'NS',
    kind: 'class1',
  });
  return { ...t, kato, ns };
}

describe('offline outbox ops', () => {
  it('turns a quick add into a draft, matching maker and road, only once per op id', () => {
    const w = world();
    const op = {
      clientOpId: newId(),
      kind: 'quick_add',
      data: {
        category: 'locomotive',
        name: 'SD40-2',
        maker: 'kato usa',
        catalogNumber: '176-8521',
        roadName: 'NS',
        roadNumber: '3200',
        price: { amountMinor: 14000, currency: 'USD' },
        seller: 'Table 12',
        boughtOn: '2026-11-28',
      },
    };
    const first = applyClientOp(w.db, w.ctx, op);
    const again = applyClientOp(w.db, w.ctx, op);
    expect(first.replayed).toBe(false);
    expect(again).toMatchObject({ itemId: first.itemId, replayed: true });
    expect(listItems(w.db, w.collectionId, {})).toHaveLength(1);

    const item = getItem(w.db, w.collectionId, first.itemId as string);
    expect(item).toMatchObject({
      status: 'draft',
      draftSource: 'quick_add',
      deliveredRoadNameId: w.ns.id,
      deliveredRoadNumber: '3200',
      pricePaidMinor: 14000,
      acquiredOn: '2026-11-28',
    });
    expect(getProduct(w.db, w.collectionId, item.productId as string)).toMatchObject({
      manufacturerId: w.kato.id,
      catalogNumberRaw: '176-8521',
    });
    expect(item.notes).toContain('Bought from: Table 12');
  });

  it('keeps unmatched names in the notes, and allows an empty quick add', () => {
    const w = world();
    const r = applyClientOp(w.db, w.ctx, {
      clientOpId: newId(),
      kind: 'quick_add',
      data: { name: 'Caboose', maker: 'Bowser', roadName: 'Pennsy' },
    });
    expect(r.unmatched).toEqual({ maker: 'Bowser', roadName: 'Pennsy' });
    const item = getItem(w.db, w.collectionId, r.itemId as string);
    expect(item.notes).toContain('Maker (not in your list yet): Bowser');
    expect(item.notes).toContain('Road name (not in your list yet): Pennsy');
    expect(applyClientOp(w.db, w.ctx, { clientOpId: newId(), kind: 'quick_add', data: {} }).itemId).toBeTruthy();
  });

  it('keeps a matched maker even without a catalog number', () => {
    const w = world();
    const r = applyClientOp(w.db, w.ctx, {
      clientOpId: newId(),
      kind: 'quick_add',
      data: { name: 'GP9', maker: 'Kato' },
    });
    const item = getItem(w.db, w.collectionId, r.itemId as string);
    expect(getProduct(w.db, w.collectionId, item.productId as string)).toMatchObject({
      manufacturerId: w.kato.id,
      name: 'GP9',
    });
  });

  it('marks a wishlist item bought as a draft with its price, and skips one no longer wanted', () => {
    const w = world();
    const wish = createItem(w.db, w.ctx, { category: 'rolling_stock', name: 'Boxcar', status: 'wishlist' });
    const r = applyClientOp(w.db, w.ctx, {
      clientOpId: newId(),
      kind: 'wishlist_bought',
      data: { itemId: wish.id, price: { amountMinor: 2200, currency: 'USD' }, boughtOn: '2026-11-28' },
    });
    expect(getItem(w.db, w.collectionId, wish.id)).toMatchObject({
      status: 'draft',
      draftSource: 'quick_add',
      pricePaidMinor: 2200,
    });
    expect(r.skipped).toBeUndefined();
    const owned = createItem(w.db, w.ctx, { category: 'rolling_stock', name: 'Hopper', status: 'owned' });
    expect(
      applyClientOp(w.db, w.ctx, { clientOpId: newId(), kind: 'wishlist_bought', data: { itemId: owned.id } }).skipped,
    ).toBe('not_on_wishlist');
  });

  it('refuses an op id reused for a different kind', () => {
    const w = world();
    const id = newId();
    applyClientOp(w.db, w.ctx, { clientOpId: id, kind: 'quick_add', data: {} });
    const wish = createItem(w.db, w.ctx, { category: 'rolling_stock', name: 'Boxcar', status: 'wishlist' });
    expect(() =>
      applyClientOp(w.db, w.ctx, { clientOpId: id, kind: 'wishlist_bought', data: { itemId: wish.id } }),
    ).toThrow();
  });
});
