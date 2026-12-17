// Bulk edit's "Set for selected items" bar: which items change, which already have the value,
// and which the field doesn't apply to.

import { describe, expect, it } from 'vitest';
import { type BulkRow, NO_SUB_TYPE, planBulkApply } from '../src/lib/bulk-apply.ts';
import type { RefRow } from '../src/lib/queries.ts';

const eq = {
  weightG: null,
  lengthScaleFt: null,
  carTypeId: null,
  couplerTypeId: null,
  wheelTypeId: null,
  wheelDiameterIn: null,
  axleLengthId: null,
};

function row(id: string, over: Partial<BulkRow> = {}): BulkRow {
  return {
    id,
    version: 3,
    category: 'rolling_stock',
    status: 'owned',
    trackingMode: 'unit',
    locationId: null,
    conditionGrade: null,
    forSale: false,
    equipment: { ...eq },
    ...over,
  } as BulkRow;
}

const ref = (id: string, parentId: string | null = null) =>
  ({ id, name: id, aliases: [], hidden: false, version: 1, scaleIds: null, parentId }) as RefRow;
const ctx = {
  scale: 'plain' as const,
  carTypes: [ref('boxcar'), ref('boxcar-50', 'boxcar'), ref('plug-door', 'boxcar'), ref('hopper')],
};

describe('planBulkApply', () => {
  it('sets a location and leaves items already there alone', () => {
    const plan = planBulkApply([row('a'), row('b', { locationId: 'shelf-2' })], 'location', 'shelf-2', ctx);
    expect(plan.changes).toEqual([{ row: expect.objectContaining({ id: 'a' }), body: { locationId: 'shelf-2' } }]);
    expect(plan.unchanged).toBe(1);
    expect(plan.notApplicable).toBe(0);
  });

  it('skips car details on items that have none', () => {
    const plan = planBulkApply([row('a'), row('b', { equipment: null })], 'coupler', 'kadee', ctx);
    expect(plan.changes.map((c) => c.body)).toEqual([{ equipment: { couplerTypeId: 'kadee' } }]);
    expect(plan.notApplicable).toBe(1);
  });

  it('keeps a sub-type when the item is already of that car type', () => {
    const plan = planBulkApply(
      [
        row('sub', { equipment: { ...eq, carTypeId: 'boxcar-50' } }),
        row('other', { equipment: { ...eq, carTypeId: 'hopper' } }),
        row('loco', { category: 'locomotive' }),
      ],
      'carType',
      'boxcar',
      ctx,
    );
    expect(plan.changes.map((c) => c.row.id)).toEqual(['other']);
    expect(plan.unchanged).toBe(1);
    expect(plan.notApplicable).toBe(1);
  });

  it('skips an item whose car type is not in the list rather than overwrite a sub-type', () => {
    const plan = planBulkApply(
      [row('sub', { equipment: { ...eq, carTypeId: 'boxcar-50' } }), row('none')],
      'carType',
      'boxcar',
      {
        ...ctx,
        carTypes: [],
      },
    );
    expect(plan.changes.map((c) => c.row.id)).toEqual(['none']);
    expect(plan.notApplicable).toBe(1);
  });

  it('skips counted track for location and condition (it has neither)', () => {
    const rows = [row('a'), row('track', { trackingMode: 'lot', equipment: null })];
    for (const [field, value] of [
      ['location', 'shelf-2'],
      ['condition', '7'],
    ] as const) {
      const plan = planBulkApply(rows, field, value, ctx);
      expect(plan.changes.map((c) => c.row.id)).toEqual(['a']);
      expect(plan.notApplicable).toBe(1);
    }
  });

  it('puts only owned single items up for sale', () => {
    const plan = planBulkApply(
      [
        row('a'),
        row('wish', { status: 'wishlist' }),
        row('lot', { trackingMode: 'lot' }),
        row('on', { forSale: true }),
      ],
      'forSale',
      'yes',
      ctx,
    );
    expect(plan.changes).toEqual([{ row: expect.objectContaining({ id: 'a' }), body: { forSale: true } }]);
    expect(plan.notApplicable).toBe(2);
    expect(plan.unchanged).toBe(1);
  });

  it('compares condition on the chosen scale', () => {
    const plan = planBulkApply([row('a', { conditionGrade: 7 }), row('b')], 'condition', '7', ctx);
    expect(plan.changes).toEqual([{ row: expect.objectContaining({ id: 'b' }), body: { conditionGrade: 7 } }]);
    expect(plan.unchanged).toBe(1);
  });

  it('puts a sub-type on cars of its type or with no type, and skips other types (2026-12-17)', () => {
    const plan = planBulkApply(
      [
        row('main', { equipment: { ...eq, carTypeId: 'boxcar' } }),
        row('sibling', { equipment: { ...eq, carTypeId: 'boxcar-50' } }),
        row('same', { equipment: { ...eq, carTypeId: 'plug-door' } }),
        row('none'),
        row('hopper', { equipment: { ...eq, carTypeId: 'hopper' } }),
        row('unknown', { equipment: { ...eq, carTypeId: 'gone' } }),
        row('loco', { category: 'locomotive' }),
      ],
      'subType',
      'plug-door',
      ctx,
    );
    expect(plan.changes.map((c) => [c.row.id, c.body])).toEqual([
      ['main', { equipment: { carTypeId: 'plug-door' } }],
      ['sibling', { equipment: { carTypeId: 'plug-door' } }],
      ['none', { equipment: { carTypeId: 'plug-door' } }],
    ]);
    expect(plan.unchanged).toBe(1);
    expect(plan.notApplicable).toBe(3);
  });

  it('"No sub-type" takes cars back to their main type', () => {
    const plan = planBulkApply(
      [
        row('sub', { equipment: { ...eq, carTypeId: 'boxcar-50' } }),
        row('main', { equipment: { ...eq, carTypeId: 'hopper' } }),
        row('none'),
      ],
      'subType',
      NO_SUB_TYPE,
      ctx,
    );
    expect(plan.changes.map((c) => [c.row.id, c.body])).toEqual([['sub', { equipment: { carTypeId: 'boxcar' } }]]);
    expect(plan.unchanged).toBe(1);
    expect(plan.notApplicable).toBe(1);
  });

  it('sets a length in scale feet on items with car details', () => {
    const plan = planBulkApply(
      [row('a'), row('b', { equipment: { ...eq, lengthScaleFt: 40 } }), row('c', { equipment: null })],
      'length',
      '40',
      ctx,
    );
    expect(plan.changes.map((c) => [c.row.id, c.body])).toEqual([['a', { equipment: { lengthScaleFt: 40 } }]]);
    expect(plan.unchanged).toBe(1);
    expect(plan.notApplicable).toBe(1);
  });
});
