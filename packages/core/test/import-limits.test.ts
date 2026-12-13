// Values the item or order itself would refuse are caught in the preview, left empty with a
// warning, instead of failing the whole import at the end (pre-beta review 2026-12-10, W8).

import { afterEach, describe, expect, it } from 'vitest';
import { applyImport, listItems, planImport } from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const sheet = {
  name: 'Cars',
  rows: [
    ['Model', 'Status', 'Cost', 'Deposit', 'Wheels', 'Capacity', 'Weight'],
    ['Boxcar', 'owned', -12.5, null, 100, 70, 40],
    ['Hopper', 'preordered', 30, -5, 33, 20_000_000, 0.5],
    ['Tank car', 'owned', 20, null, 36, 10_000, 200_000],
    ['Flatcar', 'owned', 15, null, 33, 50, 0],
  ],
};
const mapping = {
  headerRow: 1,
  firstColumn: 'A',
  lastColumn: 'G',
  defaults: { category: 'rolling_stock', status: 'owned' },
  columns: {
    A: { field: 'productName' },
    B: { field: 'status' },
    C: { field: 'cost' },
    D: { field: 'deposit' },
    E: { field: 'wheelDiameter' },
    F: { field: 'capacity' },
    G: { field: 'weightG' },
  },
};

describe('import values out of range', () => {
  it('are left empty with a warning in the preview, and the import goes through', () => {
    const { db, collectionId, ctx } = setup();
    const plan = planImport(db, collectionId, sheet, mapping);
    const [boxcar, hopper, tank] = plan.rows;
    expect(boxcar).toMatchObject({ costMinor: null, wheelDiameter: null, capacity: 70 });
    expect(boxcar?.warnings.join(' ')).toMatch(/-12\.5.*outside|outside.*-12\.5/);
    expect(boxcar?.warnings.join(' ')).toMatch(/100/);
    expect(hopper).toMatchObject({ costMinor: 3000, depositMinor: null, wheelDiameter: 33, capacity: null });
    expect(tank).toMatchObject({ costMinor: 2000, wheelDiameter: 36, capacity: 10_000, weightG: null });
    // Zero is out of range too, and says so.
    expect(plan.rows[3]).toMatchObject({ weightG: null });
    expect(plan.rows[3]?.warnings.join(' ')).toMatch(/Weight.*outside/);

    applyImport(db, ctx, { sheet, mapping, sourceKind: 'csv' });
    expect(listItems(db, collectionId, {}).length).toBe(4);
  });
});
