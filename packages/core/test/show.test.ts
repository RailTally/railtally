import { afterEach, describe, expect, it } from 'vitest';
import {
  addIdentifier,
  applyClientOp,
  confirmBoxBarcode,
  createDraftItemFromText,
  createItem,
  createProduct,
  createReference,
  showSnapshot,
} from '../src/index.ts';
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
      // A maker's code counts too: a box code that is no UPC is confirmed as one (Codex H1).
      barcodes: [expect.stringMatching(/^0*12345678905$/), 'k1'],
    });
    expect(loco?.catalogNumberNorm).toBeTruthy();
    expect(snap.items.find((i) => i.name === 'Boxcar')).toMatchObject({ wishlistMaxPriceMinor: 2500 });
  });

  it('has show purchases waiting for approval, counted as owned, with their scanned box barcode', () => {
    const t = setup();
    const op = applyClientOp(t.db, t.ctx, {
      clientOpId: '01890000-0000-7000-8000-000000000001',
      kind: 'quick_add',
      data: { name: 'Bought at the show', barcode: '012345678905' },
    });
    // A draft from Claude isn't a purchase: left out.
    createDraftItemFromText(t.db, t.ctx, { name: 'Maybe from Claude' }, { source: 'mcp', header: 'MCP' });
    const snap = showSnapshot(t.db, t.collectionId);
    expect(snap.items.map((i) => i.name)).toEqual(['Bought at the show']);
    expect(snap.items[0]).toMatchObject({
      id: op.itemId,
      status: 'owned',
      // Its barcode key and its code key (barcodeScanKeys), so a scan matches either way.
      barcodes: ['00012345678905', '012345678905'],
    });
  });

  it('keeps the letters of an unconfirmed box code, so scanning it finds it (Codex J2)', () => {
    const t = setup();
    const op = applyClientOp(t.db, t.ctx, {
      clientOpId: '01890000-0000-7000-8000-0000000000b2',
      kind: 'quick_add',
      data: { name: 'Caboose', barcode: 'AB-1234' },
    });
    const snap = showSnapshot(t.db, t.collectionId);
    expect(snap.items.find((i) => i.id === op.itemId)?.barcodes).toEqual(['ab1234']);
  });

  it("keeps a box code confirmed as a maker's code, so a scan still finds it (Codex H1)", () => {
    const t = setup();
    createReference(t.db, t.ctx, 'manufacturer', { name: 'Micro-Trains' });
    const r = applyClientOp(t.db, t.ctx, {
      clientOpId: '01890000-0000-7000-8000-0000000000a1',
      kind: 'quick_add',
      data: { name: 'State car', maker: 'Micro-Trains', catalogNumber: '02100388', barcode: '0210038800' },
    });
    const id = r.itemId as string;
    const before = showSnapshot(t.db, t.collectionId).items.find((i) => i.id === id);
    expect(before?.barcodes).toContain('0210038800');
    confirmBoxBarcode(t.db, t.ctx, id);
    const after = showSnapshot(t.db, t.collectionId).items.find((i) => i.id === id);
    expect(after?.barcodes).toContain('0210038800');
  });
});
