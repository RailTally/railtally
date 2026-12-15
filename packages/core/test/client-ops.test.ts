import { newId } from '@railtally/db/schema';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyClientOp,
  barcodeKind,
  confirmBoxBarcode,
  createItem,
  createReference,
  findProductsByBarcode,
  getItem,
  getProduct,
  listItems,
} from '../src/index.ts';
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

  it('adds a lot in one op: one price split evenly, or a price per item', () => {
    const w = world();
    const lot = {
      clientOpId: newId(),
      kind: 'quick_add_lot',
      data: {
        items: [
          { name: 'Hopper' },
          { name: 'Hopper' },
          { name: 'Boxcar', price: { amountMinor: 999, currency: 'USD' } },
        ],
        totalPrice: { amountMinor: 3000, currency: 'USD' },
        seller: 'Table 4',
        boughtOn: '2026-11-28',
      },
    };
    const r = applyClientOp(w.db, w.ctx, lot);
    expect(applyClientOp(w.db, w.ctx, lot)).toMatchObject({ replayed: true, itemIds: r.itemIds });
    expect(listItems(w.db, w.collectionId, {})).toHaveLength(3);
    const items = (r.itemIds ?? []).map((id) => getItem(w.db, w.collectionId, id));
    expect(items.map((i) => i.pricePaidMinor)).toEqual([1000, 1000, 1000]);
    expect(items.every((i) => i.status === 'draft' && i.acquiredOn === '2026-11-28')).toBe(true);
    expect(items[0]?.notes).toContain('Bought as a lot of 3 for 30.00 USD');
    expect(items[0]?.notes).toContain('Bought from: Table 4');

    const each = applyClientOp(w.db, w.ctx, {
      clientOpId: newId(),
      kind: 'quick_add_lot',
      data: {
        items: [{ name: 'Tank car', price: { amountMinor: 500, currency: 'USD' } }, { name: 'Gondola' }],
      },
    });
    expect((each.itemIds ?? []).map((id) => getItem(w.db, w.collectionId, id).pricePaidMinor)).toEqual([500, null]);
  });

  it('splits a mixed lot by share: a locomotive counts as three', () => {
    const w = world();
    const r = applyClientOp(w.db, w.ctx, {
      clientOpId: newId(),
      kind: 'quick_add_lot',
      data: {
        items: [
          { category: 'locomotive', name: 'GP38-2' },
          { category: 'rolling_stock', name: 'Boxcar' },
          { category: 'structure', name: 'Station kit', costWeight: 2 },
        ],
        totalPrice: { amountMinor: 12000, currency: 'USD' },
      },
    });
    const prices = (r.itemIds ?? []).map((id) => getItem(w.db, w.collectionId, id).pricePaidMinor);
    expect(prices).toEqual([6000, 2000, 4000]);
    expect(getItem(w.db, w.collectionId, r.itemId as string).notes).toContain('split by share');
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

  it('keeps a scanned box barcode on the draft until it is confirmed, then puts it on the product', () => {
    const w = world();
    const r = applyClientOp(w.db, w.ctx, {
      clientOpId: newId(),
      kind: 'quick_add',
      data: { name: 'SD40-2', maker: 'Kato', catalogNumber: '176-8521', barcode: '012345678905' },
    });
    const item = getItem(w.db, w.collectionId, r.itemId as string);
    expect(item.boxBarcode).toBe('012345678905');
    expect(item.notes).toContain('Box barcode (not checked against the item): 012345678905');
    // Not on the product until confirmed: cases get swapped.
    expect(getProduct(w.db, w.collectionId, item.productId as string).identifiers).toHaveLength(0);

    const { item: after } = confirmBoxBarcode(w.db, w.ctx, item.id);
    expect(after.boxBarcode).toBeNull();
    expect(getProduct(w.db, w.collectionId, item.productId as string).identifiers).toEqual([
      expect.objectContaining({ kind: 'upc', valueNorm: '00012345678905' }),
    ]);
    expect(() => confirmBoxBarcode(w.db, w.ctx, item.id)).toThrow(/no box barcode/);
  });

  it('needs a product before a box barcode can be confirmed', () => {
    const w = world();
    const loose = createItem(w.db, w.ctx, { category: 'rolling_stock', name: 'Boxcar', boxBarcode: '4901234567894' });
    expect(() => confirmBoxBarcode(w.db, w.ctx, loose.id)).toThrow(/product/);
    expect(barcodeKind('4901234567894')).toBe('jan');
    expect(barcodeKind('5012345678900')).toBe('ean');
  });

  it('keeps a code that is no UPC, EAN or JAN as a manufacturer code', () => {
    expect(barcodeKind('0210038800')).toBe('mfr_sku'); // Micro-Trains item number, 10 digits
    expect(barcodeKind('96385074')).toBe('ean'); // valid GTIN-8
    expect(barcodeKind('12345670')).toBe('ean');
    expect(barcodeKind('12345678')).toBe('mfr_sku'); // 8 digits, wrong check digit
    expect(barcodeKind('002100385002')).toBe('upc'); // wrong check digit: still flagged as a UPC
    const w = world();
    const r = applyClientOp(w.db, w.ctx, {
      clientOpId: newId(),
      kind: 'quick_add',
      data: { name: 'State car', maker: 'Kato', catalogNumber: '02100388', barcode: '0210038800' },
    });
    const item = getItem(w.db, w.collectionId, r.itemId as string);
    confirmBoxBarcode(w.db, w.ctx, item.id);
    expect(getProduct(w.db, w.collectionId, item.productId as string).identifiers).toEqual([
      expect.objectContaining({ kind: 'mfr_sku', value: '0210038800' }),
    ]);
    expect(findProductsByBarcode(w.db, w.collectionId, '0210038800').map((p) => p.id)).toEqual([item.productId]);
  });
});
