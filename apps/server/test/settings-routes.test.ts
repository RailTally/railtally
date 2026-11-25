import { schema } from '@railtally/db';
import { afterEach, describe, expect, it } from 'vitest';
import { body, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

describe('settings routes', () => {
  it('reads and changes settings and the collection; only the owner changes the collection', async () => {
    const { send, db } = await ownerApp();
    const first = await body(send('GET', '/settings'));
    expect(first.settings['scales.mine']).toEqual([]);
    expect(first.collection.baseCurrency).toBe('USD');

    const scale = await body(send('POST', '/reference/scale', { name: 'Zm', ratio: 220, gaugeMm: 6.5 }));
    const changed = await body(send('PATCH', '/settings', { 'scales.mine': [scale.id] }));
    expect(changed.settings['scales.mine']).toEqual([scale.id]);

    const renamed = await body(send('PATCH', '', { version: first.collection.version, name: 'Layout stock' }));
    expect(renamed.name).toBe('Layout stock');

    db.update(schema.memberships).set({ role: 'editor' }).run();
    expect((await send('PATCH', '', { version: renamed.version, name: 'Nope' })).status).toBe(403);
    expect((await send('PATCH', '/settings', { 'spend_tracking.enabled': true })).status).toBe(200);
  });

  it('lists item summaries with names for the list screen', async () => {
    const { send } = await ownerApp();
    const maker = await body(send('POST', '/reference/manufacturer', { name: 'Fleischmann' }));
    const { product } = await body(
      send('POST', '/products', { category: 'locomotive', name: 'BR 218', manufacturerId: maker.id }),
    );
    await send('POST', '/items', { productId: product.id });
    const res = await body(send('GET', '/items?view=summary&status=owned'));
    expect(res.items[0]).toMatchObject({ displayName: 'BR 218', manufacturerName: 'Fleischmann' });
  });
});

describe('My regions', () => {
  it('asks the server to load newly added regions when "My regions" changes', async () => {
    const calls: string[] = [];
    const { send, collectionId } = await ownerApp({ onRegionsChanged: (_db, id) => calls.push(id) });
    await send('PATCH', '/settings', { 'spend_tracking.enabled': true });
    expect(calls).toEqual([]); // other settings don't reload anything
    const res = await body(send('PATCH', '/settings', { 'regions.mine': ['north_america', 'japan'] }));
    expect(res.settings['regions.mine']).toEqual(['north_america', 'japan']);
    expect(calls).toEqual([collectionId]);
  });
});
