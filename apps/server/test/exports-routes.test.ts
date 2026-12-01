import { createItem } from '@railtally/core';
import { afterEach, describe, expect, it } from 'vitest';
import { body, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

describe('CSV exports', () => {
  it('exports filtered items, a reference list and orders as CSV downloads', async () => {
    const { send } = await ownerApp();
    const maker = await body(send('POST', '/reference/manufacturer', { name: 'Kato' }));
    const { product } = await body(
      send('POST', '/products', {
        category: 'locomotive',
        name: 'SD40-2',
        manufacturerId: maker.id,
        catalogNumber: '176-8521',
      }),
    );
    const item = await body(send('POST', '/items', { productId: product.id, notes: '=cmd|calc' }));
    await send('POST', '/items', { category: 'structure', name: 'Station', status: 'wishlist' });
    await send('POST', '/orders', {
      orderedOn: '2026-11-20',
      currency: 'USD',
      totalMinor: 18301,
      lines: [{ kind: 'item', itemId: item.id, unitPriceMinor: 18301 }],
    });

    const res = await send('GET', '/export/items.csv?status=owned');
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(res.headers.get('content-disposition')).toMatch(
      /attachment; filename="railtally-items-\d{4}-\d{2}-\d{2}\.csv"/,
    );
    const text = await res.text();
    const lines = text.replace(/^﻿/, '').trim().split('\r\n');
    expect(lines).toHaveLength(2); // header + the owned loco (the wishlist station is filtered out)
    expect(lines[1]).toContain('SD40-2,locomotive,owned,Kato,176-8521');
    expect(lines[1]).toContain('183.01,USD');
    expect(lines[1]).toContain("'=cmd|calc"); // formula neutralized

    const makers = await (await send('GET', '/export/reference/manufacturer.csv')).text();
    expect(makers).toContain('Kato');
    expect((await send('GET', '/export/reference/spaceships.csv')).status).toBe(404);
    expect(await (await send('GET', '/export/orders.csv')).text()).toContain('183.01');
  });
});

describe('CSV exports of big collections (L2 review C1)', () => {
  it('exports every item, not just the first 1000', async () => {
    const { db, collectionId, userId, send } = await ownerApp();
    const ctx = { collectionId, actor: { kind: 'user' as const, userId } };
    db.transaction((tx) => {
      for (let i = 0; i < 1001; i++) {
        createItem(tx as unknown as typeof db, ctx, { category: 'accessory', name: `Item ${i}`, status: 'owned' });
      }
    });
    const text = await (await send('GET', '/export/items.csv')).text();
    expect(text.trim().split('\r\n')).toHaveLength(1 + 1001);
  }, 60_000);
});
