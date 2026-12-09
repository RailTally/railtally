import { afterEach, describe, expect, it } from 'vitest';
import { createProduct, createReference, planImport } from '../src/index.ts';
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
