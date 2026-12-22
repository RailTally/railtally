import { afterEach, describe, expect, it } from 'vitest';
import { applyImport, createProduct, createReference, listProducts, planImport } from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

describe('matching rows to catalog entries (Codex adversarial review 2026-12-09, batch 4)', () => {
  const world = () => {
    const t = setup();
    const kato = createReference(t.db, t.ctx, 'manufacturer', { name: 'Kato' });
    const ho = createReference(t.db, t.ctx, 'scale', { name: 'HO', ratio: 87, gaugeMm: 16.5 });
    const n = createReference(t.db, t.ctx, 'scale', { name: 'N', ratio: 160, gaugeMm: 9 });
    const base = { category: 'locomotive' as const, manufacturerId: kato.id, catalogNumber: '37-6501', name: 'SD70' };
    const inHo = createProduct(t.db, t.ctx, { ...base, scaleId: ho.id }).product;
    const inN = createProduct(t.db, t.ctx, { ...base, scaleId: n.id }).product;
    return { t, ho, n, inHo, inN };
  };
  const mapping = (defaults: Record<string, unknown> = {}) => ({
    headerRow: 1,
    firstColumn: 'A',
    lastColumn: 'C',
    defaults: { category: 'locomotive', status: 'owned', ...defaults },
    columns: { A: { field: 'manufacturer' }, B: { field: 'catalogNumber' }, C: { field: 'productName' } },
  });
  const sheet = {
    name: 'S',
    rows: [
      ['Maker', 'Cat', 'Name'],
      ['Kato', '37-6501', 'SD70'],
    ],
  };

  it('picks the entry in the row’s scale', () => {
    const { t, n, inN } = world();
    const plan = planImport(t.db, t.collectionId, sheet, mapping({ scaleId: n.id }));
    expect(plan.rows[0]?.existingProductId).toBe(inN.id);
  });

  it('guesses none when several fit, and says why', () => {
    const { t } = world();
    const plan = planImport(t.db, t.collectionId, sheet, mapping());
    expect(plan.rows[0]?.existingProductId).toBeNull();
    expect(plan.rows[0]?.warnings.join(' ')).toMatch(/2 catalog entries/);
  });

  it('never takes an entry of another category, and keeps two scales apart within one sheet', () => {
    const { t, ho } = world();
    const cars = planImport(t.db, t.collectionId, sheet, mapping({ category: 'rolling_stock', scaleId: ho.id }));
    expect(cars.rows[0]?.existingProductId).toBeNull();
    const plan = planImport(t.db, t.collectionId, sheet, mapping({ scaleId: ho.id }));
    expect(plan.rows[0]?.productKey).toContain(ho.id);
    // A loco and a car with one maker, number and scale are two new entries, not one.
    const mixed = planImport(
      t.db,
      t.collectionId,
      {
        name: 'S',
        rows: [
          ['Maker', 'Cat', 'Name', 'Kind'],
          ['Kato', '99-1', 'A', 'locomotive'],
          ['Kato', '99-1', 'B', 'rolling stock'],
        ],
      },
      { ...mapping({ scaleId: ho.id }), lastColumn: 'D', columns: { ...mapping().columns, D: { field: 'category' } } },
    );
    expect(mixed.rows.map((r) => r.category)).toEqual(['locomotive', 'rolling_stock']);
    expect(mixed.rows[0]?.productKey).not.toBe(mixed.rows[1]?.productKey);
  });
});

describe('rows with no maker (W22)', () => {
  const mapping = {
    headerRow: 1,
    firstColumn: 'A',
    lastColumn: 'C',
    defaults: { category: 'rolling_stock', status: 'owned' },
    columns: { A: { field: 'manufacturer' }, B: { field: 'catalogNumber' }, C: { field: 'productName' } },
  };
  const rows = (...r: string[][]) => ({ name: 'S', rows: [['Maker', 'Cat', 'Name'], ...r] });

  it('keeps two different products with the same number apart, and flags the second', () => {
    const t = setup();
    const sheet = rows(['', '101', 'Boxcar'], ['', '101', 'Tank car']);
    const plan = planImport(t.db, t.collectionId, sheet, mapping);
    expect(plan.counts.newProducts).toBe(2);
    expect(plan.rows[0]?.productKey).not.toBe(plan.rows[1]?.productKey);
    expect(plan.rows[1]?.warnings.join(' ')).toContain('Row 2 also has no maker');
    applyImport(t.db, t.ctx, { sheet, mapping, sourceKind: 'csv' });
    expect(
      listProducts(t.db, t.collectionId)
        .map((p) => p.name)
        .sort(),
    ).toEqual(['Boxcar', 'Tank car']);
  });

  it('keeps apart names in other scripts that normalise to nothing', () => {
    const t = setup();
    const plan = planImport(t.db, t.collectionId, rows(['', '101', '客車'], ['', '101', '貨車']), mapping);
    expect(plan.counts.newProducts).toBe(2);
    expect(plan.rows[1]?.warnings.join(' ')).toContain('Row 2 also has no maker');
  });

  it('keeps apart names that differ only by a combining mark (voiced kana, Indic vowels)', () => {
    const t = setup();
    const kana = planImport(t.db, t.collectionId, rows(['', '101', 'バス'], ['', '101', 'パス']), mapping);
    expect(kana.counts.newProducts).toBe(2);
    const hindi = planImport(t.db, t.collectionId, rows(['', '102', 'काला'], ['', '102', 'किला']), mapping);
    expect(hindi.counts.newProducts).toBe(2);
  });

  it('folds accents that cannot be composed into the Latin letter', () => {
    const t = setup();
    const plan = planImport(t.db, t.collectionId, rows(['', '101', 'M\u0308 car'], ['', '101', 'M car']), mapping);
    expect(plan.counts.newProducts).toBe(1);
  });

  it('still joins names that differ only by folding (ß/ss, full-width letters)', () => {
    const t = setup();
    const plan = planImport(t.db, t.collectionId, rows(['', '101', 'Straße'], ['', '101', 'ＳＴＲＡＳＳＥ']), mapping);
    expect(plan.counts.newProducts).toBe(1);
  });

  it('does not warn about a row you have left out', () => {
    const t = setup();
    const plan = planImport(t.db, t.collectionId, rows(['', '101', 'Boxcar'], ['', '101', 'Tank car']), {
      ...mapping,
      skipRows: [2],
    });
    expect(plan.rows[1]?.warnings.join(' ')).not.toContain('no maker');
  });

  it('still joins rows with the same number and the same name', () => {
    const t = setup();
    const plan = planImport(t.db, t.collectionId, rows(['', '101', 'Boxcar'], ['', '101', ' boxcar ']), mapping);
    expect(plan.counts.newProducts).toBe(1);
    expect(plan.rows[1]?.warnings.join(' ')).not.toContain('no maker');
  });

  it('does not change rows that have a maker', () => {
    const t = setup();
    const plan = planImport(
      t.db,
      t.collectionId,
      rows(['Kato', '101', 'Boxcar'], ['Kato', '101', 'Tank car']),
      mapping,
    );
    expect(plan.counts.newProducts).toBe(1);
  });
});
