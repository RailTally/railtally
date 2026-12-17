// Barcode column in a spreadsheet import (2026-12-17): codes go straight onto the row's catalog
// entry, and undo takes off only what the import added.

import { afterEach, describe, expect, it } from 'vitest';
import {
  addIdentifier,
  applyImport,
  createProduct,
  createReference,
  findProductsByBarcode,
  getProduct,
  planImport,
  readBarcodes,
  suggestField,
  undoImport,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const mapping = {
  headerRow: 1,
  firstColumn: 'A',
  lastColumn: 'D',
  defaults: { category: 'rolling_stock', status: 'owned' },
  columns: {
    A: { field: 'manufacturer' },
    B: { field: 'catalogNumber' },
    C: { field: 'productName' },
    D: { field: 'barcode' },
  },
};

const codesOf = (db: Parameters<typeof getProduct>[0], collectionId: string, productId: string) =>
  getProduct(db, collectionId, productId)
    .identifiers.map((i) => `${i.kind}:${i.value}`)
    .sort();

describe('Barcode import column', () => {
  it('guesses it from barcode headers, not as a product number', () => {
    for (const h of ['UPC', 'UPC code', 'EAN', 'Barcode', 'Bar code', 'Barcode number', 'GTIN']) {
      expect(suggestField(h)).toBe('barcode');
    }
    expect(suggestField('Product number')).toBe('catalogNumber');
  });

  it('reads codes, puts back a lost leading zero and refuses what is not a barcode', () => {
    expect(readBarcodes('n/a')).toEqual({ codes: [], bad: [] });
    // 022899123455 is a valid UPC; Excel keeps it as the number 22899123455.
    expect(readBarcodes(22899123455)).toEqual({ codes: ['022899123455'], bad: [] });
    expect(readBarcodes('0 22899 12345 5; 4949727000005')).toEqual({
      codes: ['022899123455', '4949727000005'],
      bad: [],
    });
    expect(readBarcodes('2.28991E+11, 1234, ABC-12345678')).toEqual({
      codes: [],
      bad: ['2.28991E+11', '1234', 'ABC-12345678'],
    });
    expect(readBarcodes(null)).toEqual({ codes: [], bad: [] });
  });

  it('adds codes to new and existing catalog entries; undo takes off only its own', () => {
    const { db, ctx, collectionId } = setup();
    const maker = createReference(db, ctx, 'manufacturer', { name: 'Athearn' });
    const existing = createProduct(db, ctx, {
      category: 'rolling_stock',
      name: 'Boxcar',
      manufacturerId: maker.id,
      catalogNumber: '1001',
    }).product.id;
    addIdentifier(db, ctx, existing, { kind: 'upc', value: '022899123455' });
    const other = createProduct(db, ctx, { category: 'rolling_stock', name: 'Hopper' }).product.id;
    addIdentifier(db, ctx, other, { kind: 'ean', value: '4006592000004' });

    const sheet = {
      name: 'Cars',
      rows: [
        ['Maker', 'Product number', 'Model', 'UPC'],
        // Already has this code, plus a new one; the 12-digit one has a wrong check digit.
        ['Athearn', '1001', 'Boxcar', '022899123455; 022899123453'],
        ['Athearn', '2002', 'Tank car', 4006592000004],
        ['Athearn', '3003', 'Flatcar', 'n/a'],
      ],
    };
    const plan = planImport(db, collectionId, sheet, mapping);
    expect(plan.rows[0]?.barcodes).toEqual(['022899123455', '022899123453']);
    expect(plan.rows[0]?.warnings.join(' ')).toContain('wrong check digit');
    expect(plan.rows[0]?.warnings.join(' ')).not.toContain('also on another catalog entry');
    expect(plan.rows[1]?.warnings.join(' ')).toContain('also on another catalog entry');
    expect(plan.rows[2]?.barcodes).toEqual([]);
    expect(plan.rows[2]?.warnings.join(' ')).not.toContain('Barcode');

    const { batch } = applyImport(db, ctx, { sheet, mapping, sourceKind: 'xlsx' });
    expect(codesOf(db, collectionId, existing)).toEqual(['upc:022899123453', 'upc:022899123455']);
    // Both entries carry the shared code now.
    const shared = findProductsByBarcode(db, collectionId, '4006592000004').map((p) => p.name);
    expect(shared.sort()).toEqual(['Hopper', 'Tank car']);

    undoImport(db, ctx, batch.id);
    // The code that was there before stays; the one the import added is gone.
    expect(codesOf(db, collectionId, existing)).toEqual(['upc:022899123455']);
  });

  it('warns when two rows of the sheet put one code on different entries, not on the same entry', () => {
    const { db, collectionId } = setup();
    const sheet = {
      name: 'Cars',
      rows: [
        ['Maker', 'Product number', 'Model', 'UPC'],
        ['Athearn', '1001', 'Boxcar', '022899123455'],
        ['Athearn', '1001', 'Boxcar', '022899123455'],
        ['Athearn', '2002', 'Tank car', '22899123455'],
      ],
    };
    const plan = planImport(db, collectionId, sheet, mapping);
    expect(plan.rows[0]?.warnings.join(' ')).not.toContain('also on another');
    // The same entry again (a second copy) is fine.
    expect(plan.rows[1]?.warnings.join(' ')).not.toContain('also on another');
    // The lost leading zero doesn't hide it.
    expect(plan.rows[2]?.warnings.join(' ')).toContain('also on another catalog entry');
  });

  it("warns when the code is another entry's maker's code (a 10-digit Micro-Trains box)", () => {
    const { db, ctx, collectionId } = setup();
    const other = createProduct(db, ctx, { category: 'rolling_stock', name: 'Gondola' }).product.id;
    addIdentifier(db, ctx, other, { kind: 'mfr_sku', value: '0210038800' });
    const sheet = {
      name: 'Cars',
      rows: [
        ['Maker', 'Product number', 'Model', 'UPC'],
        ['Micro-Trains', '021 00 388', 'Boxcar', '0210038800'],
      ],
    };
    const plan = planImport(db, collectionId, sheet, mapping);
    expect(plan.rows[0]?.warnings.join(' ')).toContain('also on another catalog entry');
  });
});
