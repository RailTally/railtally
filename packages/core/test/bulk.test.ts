import { afterEach, describe, expect, it } from 'vitest';
import { createItem, createPack, listItemsForBulk } from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

describe('bulk edit rows', () => {
  it('list the filtered items with their car details and version, leaving sets out', () => {
    const t = setup();
    const car = createItem(t.db, t.ctx, {
      category: 'rolling_stock',
      name: 'Boxcar',
      status: 'owned',
      equipment: { weightG: 120, lengthScaleFt: 50 },
    });
    createItem(t.db, t.ctx, { category: 'structure', name: 'Station', status: 'owned' });
    createPack(t.db, t.ctx, {
      category: 'rolling_stock',
      name: 'Two-pack',
      status: 'owned',
      children: [{ category: 'rolling_stock', name: 'Hopper', quantity: 2 }],
    });
    const rows = listItemsForBulk(t.db, t.collectionId, { status: ['owned'] });
    expect(rows.map((r) => r.displayName).sort()).toEqual(['Boxcar', 'Hopper', 'Hopper', 'Station']);
    expect(rows.find((r) => r.id === car.id)).toMatchObject({
      version: car.version,
      equipment: { weightG: 120, lengthScaleFt: 50 },
    });
    expect(rows.find((r) => r.displayName === 'Station')?.equipment).toBeNull();
  });
});
