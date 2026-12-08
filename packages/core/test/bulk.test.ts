import { afterEach, describe, expect, it } from 'vitest';
import { createItem, createPack, hasMoreItems, listItemsForBulk } from '../src/index.ts';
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

  it('say a page made only of sets is not the end (Codex review #37)', () => {
    const t = setup();
    // One row a page, newest first; the pack itself is left out, so its page is empty, and the
    // older station still comes after it.
    createItem(t.db, t.ctx, { category: 'structure', name: 'Old station', status: 'owned' });
    createPack(t.db, t.ctx, {
      category: 'rolling_stock',
      name: 'Two-pack',
      status: 'owned',
      children: [{ category: 'rolling_stock', name: 'Hopper', quantity: 1 }],
    });
    createItem(t.db, t.ctx, { category: 'structure', name: 'Station', status: 'owned' });
    const pages: { names: (string | null)[]; more: boolean }[] = [];
    for (let offset = 0; offset < 10; offset++) {
      const opts = { status: ['owned' as const], limit: 1, offset };
      pages.push({
        names: listItemsForBulk(t.db, t.collectionId, opts).map((r) => r.displayName),
        more: hasMoreItems(t.db, t.collectionId, opts),
      });
      if (!pages.at(-1)?.more) break;
    }
    expect(pages.flatMap((p) => p.names).sort()).toEqual(['Hopper', 'Old station', 'Station']);
    const empty = pages.filter((p) => p.names.length === 0);
    expect(empty).toEqual([{ names: [], more: true }]);
    expect(pages.at(-1)).toEqual({ names: ['Old station'], more: false });
  });
});
