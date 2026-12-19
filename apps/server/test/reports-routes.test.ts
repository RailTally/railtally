import { afterEach, describe, expect, it } from 'vitest';
import { body, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

describe('dashboard and report routes', () => {
  it('serve the dashboard and the three reports', async () => {
    const { send } = await ownerApp();
    const road = await body(
      send('POST', '/reference/road_name', { name: 'Norfolk Southern', reportingMark: 'NS', kind: 'class1' }),
    );
    for (let i = 0; i < 2; i++) {
      await body(
        send('POST', '/items', {
          category: 'rolling_stock',
          name: 'Hopper',
          status: 'owned',
          deliveredRoadNameId: road.id,
          deliveredRoadNumber: '76430',
        }),
      );
    }
    const d = await body(send('GET', '/dashboard'));
    expect(d.currency).toBe('USD');
    expect(d.value.total.items).toBe(2);
    expect(d.activity).toHaveLength(2);

    const dup = await body(send('GET', '/reports/duplicates'));
    expect(dup.groups).toEqual([expect.objectContaining({ label: 'NS 76430' })]);
    expect(dup.groups[0].items).toHaveLength(2);
    expect(await body(send('GET', '/reports/weights'))).toMatchObject({ underweight: [], notWeighed: 2 });
    expect(await body(send('GET', '/reports/wheelsets'))).toMatchObject({ groups: [], unknownWheels: 2 });
  });

  it('serves the spending report', async () => {
    const { send } = await ownerApp();
    await body(
      send('POST', '/items', {
        category: 'rolling_stock',
        name: 'Hopper',
        status: 'owned',
        pricePaid: { amountMinor: 4500, currency: 'USD' },
        acquired: { on: '2026-03-01', precision: 'day' },
      }),
    );
    expect(await body(send('GET', '/reports/spending'))).toMatchObject({
      baseCurrency: 'USD',
      years: [{ year: 2026, itemsMinor: 4500, spentMinor: 4500 }],
      leftOut: 0,
    });
    expect(await body(send('GET', '/reports/spending/2026'))).toMatchObject({
      totalMinor: 4500,
      rows: [{ origin: 'item' }],
    });
    expect(await body(send('GET', '/reports/spending/none'))).toMatchObject({ totalMinor: 0, rows: [] });
    expect((await send('GET', '/reports/spending/soon')).status).toBe(404);
  });
});

describe('show snapshot and outbox routes', () => {
  it('serves the show snapshot and applies an outbox op once', async () => {
    const { send } = await ownerApp();
    await body(send('POST', '/items', { category: 'rolling_stock', name: 'Boxcar', status: 'wishlist' }));
    const snap = await body(send('GET', '/show-snapshot'));
    expect(snap.items).toHaveLength(1);

    const op = { clientOpId: '01a21d38-215d-788d-9b7c-e1977498c6d2', kind: 'quick_add', data: { name: 'Caboose' } };
    const first = await send('POST', '/client-ops', op);
    expect(first.status).toBe(201);
    const again = await send('POST', '/client-ops', op);
    expect(again.status).toBe(200);
    const replay = (await again.json()) as { replayed: boolean; serverAt: number };
    expect(replay.replayed).toBe(true);
    expect(replay.serverAt).toBeGreaterThan(snap.generatedAt - 1);
    // A retry says when it was first applied, not when the retry came.
    expect(replay.serverAt).toBe(((await first.json()) as { serverAt: number }).serverAt);
    const drafts = await body(send('GET', '/items?status=draft'));
    expect(drafts.items ?? drafts).toHaveLength(1);
  });
});
