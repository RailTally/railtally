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
});
