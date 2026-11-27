import { afterEach, describe, expect, it } from 'vitest';
import { addIdentifier, createItem, createProduct, createReference, showSnapshot } from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

describe('show snapshot', () => {
  it('has owned, preordered and wishlist items with barcodes and normalized numbers', () => {
    const t = setup();
    const kato = createReference(t.db, t.ctx, 'manufacturer', { name: 'Kato' });
    const { product } = createProduct(t.db, t.ctx, {
      category: 'locomotive',
      name: 'SD40-2',
      manufacturerId: kato.id,
      catalogNumber: '176-8521',
    });
    addIdentifier(t.db, t.ctx, product.id, { kind: 'upc', value: '0 12345 67890 5' });
    addIdentifier(t.db, t.ctx, product.id, { kind: 'mfr_sku', value: 'K-1' });
    const owned = createItem(t.db, t.ctx, { productId: product.id, status: 'owned', deliveredRoadNumber: '0071' });
    createItem(t.db, t.ctx, {
      category: 'rolling_stock',
      name: 'Boxcar',
      status: 'wishlist',
      wishlistMaxPrice: { amountMinor: 2500, currency: 'USD' },
    });
    createItem(t.db, t.ctx, { category: 'rolling_stock', name: 'Sold car', status: 'sold' });
    const snap = showSnapshot(t.db, t.collectionId);
    expect(snap.items.map((i) => i.name).sort()).toEqual(['Boxcar', 'SD40-2']);
    const loco = snap.items.find((i) => i.id === owned.id);
    expect(loco).toMatchObject({
      manufacturer: 'Kato',
      catalogNumber: '176-8521',
      roadNumber: '0071',
      barcodes: [expect.stringMatching(/^0*12345678905$/)],
    });
    expect(loco?.catalogNumberNorm).toBeTruthy();
    expect(snap.items.find((i) => i.name === 'Boxcar')).toMatchObject({ wishlistMaxPriceMinor: 2500 });
  });
});
