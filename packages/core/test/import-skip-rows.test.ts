// Rows unticked in the import preview (mapping.skipRows, 2026-12-11): left out of the import,
// of its counts and of the list entries, guesses and value choices it offers.

import { manufacturers } from '@railtally/db/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { applyImport, CoreError, listImportMappings, listItems, listProducts, planImport } from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const sheet = {
  name: 'Cars',
  rows: [
    ['Manufacturer', 'Model', 'Status', 'Cost'],
    ['Zeta Models', 'Boxcar', 'owned', 10],
    ['Omega Works', 'Hopper', 'owned', 20],
    ['Zeta Models', 'Caboose', 'Weird status', 30],
    [null, null, null, 40],
  ],
};
const mapping = (skipRows?: number[], extra: Record<string, unknown> = {}) => ({
  headerRow: 1,
  firstColumn: 'A',
  lastColumn: 'D',
  defaults: { category: 'rolling_stock', status: 'owned' },
  columns: {
    A: { field: 'manufacturer' },
    B: { field: 'productName' },
    C: { field: 'status' },
    D: { field: 'cost' },
  },
  ...(skipRows ? { skipRows } : {}),
  ...extra,
});

describe('rows unticked in the import preview', () => {
  it('are left out of the counts, the total and what the preview offers to add or choose', () => {
    const { db, collectionId } = setup();
    const all = planImport(db, collectionId, sheet, mapping());
    expect(all.counts).toMatchObject({ items: 3, skipped: 1 });
    expect(all.newReferences.map((r) => r.name).sort()).toEqual(['Omega Works', 'Zeta Models']);
    expect(all.listValues.map((v) => v.raw)).toContain('Weird status');

    const plan = planImport(db, collectionId, sheet, mapping([3, 4]));
    expect(plan.counts).toMatchObject({ rows: 4, items: 1, skipped: 3 });
    expect(plan.totalCostMinor).toBe(1000);
    expect(plan.newReferences.map((r) => r.name)).toEqual(['Zeta Models']);
    expect(plan.listValues.map((v) => v.raw)).not.toContain('Weird status');
    // Still listed, so they can be ticked again; the row with nothing to go on stays skipped either way.
    expect(plan.rows.map((r) => [r.row, r.skippedByYou, r.skip !== null])).toEqual([
      [2, false, false],
      [3, true, true],
      [4, true, true],
      [5, false, true],
    ]);
    expect(plan.rows[1]?.productName).toBe('Hopper');
  });

  it('are not imported, and a saved mapping does not keep them', () => {
    const { db, ctx, collectionId } = setup();
    applyImport(db, ctx, { sheet, mapping: mapping([3, 4], { saveAs: 'Cars layout' }), sourceKind: 'csv' });
    expect(listItems(db, collectionId)).toHaveLength(1);
    expect(listProducts(db, collectionId).map((p) => p.name)).toEqual(['Boxcar']);
    expect(
      db
        .select()
        .from(manufacturers)
        .all()
        .some((m) => m.name === 'Omega Works'),
    ).toBe(false);
    const saved = listImportMappings(db, collectionId);
    expect(saved).toHaveLength(1);
    expect(saved[0]?.config).not.toHaveProperty('skipRows');
  });

  it('add no road names or axle lengths of their own to the new list entries (Codex review of dc5554b)', () => {
    const { db, ctx, collectionId } = setup();
    const cars = {
      name: 'Cars',
      rows: [
        ['Manufacturer', 'Model', 'Road', 'Axle'],
        ['Zeta Models', 'Boxcar', 'Zeta Road', '0.999'],
        ['Zeta Models', 'Hopper', 'Unticked Road', '0.777'],
      ],
    };
    const m = {
      headerRow: 1,
      firstColumn: 'A',
      lastColumn: 'D',
      defaults: { category: 'rolling_stock', status: 'owned' },
      columns: {
        A: { field: 'manufacturer' },
        B: { field: 'productName' },
        C: { field: 'roadName' },
        D: { field: 'axleLength' },
      },
      skipRows: [3],
    };
    const plan = planImport(db, collectionId, cars, m);
    const names = plan.newReferences.map((r) => r.name);
    expect(names).toContain('Zeta Road');
    expect(names).not.toContain('Unticked Road');
    expect(names.some((n) => n.startsWith('0.777'))).toBe(false);
    const { batch } = applyImport(db, ctx, { sheet: cars, mapping: m, sourceKind: 'csv' });
    expect((batch.summary as { newReferences: number }).newReferences).toBe(plan.newReferences.length);
  });

  it('say "nothing to identify" for a row that has nothing, unticked or not (Antigravity review of dc5554b)', () => {
    const { db, collectionId } = setup();
    const row5 = planImport(db, collectionId, sheet, mapping([5])).rows.find((r) => r.row === 5);
    expect(row5).toMatchObject({ skippedByYou: false, skip: expect.stringMatching(/Nothing to identify/) });
  });

  it('can leave nothing to import, which is refused', () => {
    const { db, ctx } = setup();
    expect(() => applyImport(db, ctx, { sheet, mapping: mapping([2, 3, 4]), sourceKind: 'csv' })).toThrow(CoreError);
  });

  it('are only for importing new items, not for updating existing ones', () => {
    const { db, collectionId } = setup();
    expect(() => planImport(db, collectionId, sheet, mapping([2], { mode: 'update' }))).toThrow(CoreError);
  });
});
