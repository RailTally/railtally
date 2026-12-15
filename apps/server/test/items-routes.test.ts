import { afterEach, describe, expect, it } from 'vitest';
import { body, json, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

describe('item routes', () => {
  it('create, edit, change status, read history, trash and restore', async () => {
    const { send } = await ownerApp();
    const created = await send('POST', '/items', {
      category: 'locomotive',
      name: 'GP38-2',
      status: 'preordered',
      eta: { on: '2026-03-01', precision: 'month' },
      locomotive: { dccStatus: 'dcc_ready' },
    });
    expect(created.status).toBe(201);
    const item = await body(created);
    expect(item).toMatchObject({ status: 'preordered', locomotive: { dccStatus: 'dcc_ready' } });

    const patched = await body(send('PATCH', `/items/${item.id}`, { version: 1, currentRoadNumber: '0042' }));
    expect(patched).toMatchObject({ currentRoadNumber: '0042', version: 2 });

    const bad = await send('POST', `/items/${item.id}/status`, { to: 'sold', version: 2 });
    expect(bad.status).toBe(400);
    const owned = await body(send('POST', `/items/${item.id}/status`, { to: 'owned', version: 2 }));
    expect(owned.status).toBe('owned');

    const events = await body(send('GET', `/items/${item.id}/events`));
    expect(events.events.map((e: { toStatus: string }) => e.toStatus)).toEqual(['preordered', 'owned']);

    const history = await body(send('GET', `/items/${item.id}/history`));
    expect(history.entries.map((e: { title: string }) => e.title)).toEqual([
      'Preordered → Owned',
      'Edited',
      'Added as preordered',
    ]);
    expect(history.entries[1].lines).toEqual(['Road number: 0042']);
    expect((await send('GET', '/items/01a21d38-215d-788d-9b7c-e1977498c6d2/history')).status).toBe(404);

    expect((await send('GET', '/items?status=owned,wishlist')).status).toBe(200);
    expect((await body(send('GET', '/items?status=wishlist'))).items).toEqual([]);
    expect((await body(send('GET', '/items?q=0042'))).items.map((i: { id: string }) => i.id)).toEqual([item.id]);
    expect((await body(send('GET', '/items?q=gp38'))).items).toHaveLength(1);

    expect((await send('DELETE', `/items/${item.id}`)).status).toBe(204);
    expect((await body(send('GET', '/items'))).items).toEqual([]);
    expect((await body(send('POST', `/items/${item.id}/restore`))).deletedAt).toBeNull();
  });

  it('lets write:draft tokens create and edit drafts only', async () => {
    const { app, cookie, send } = await ownerApp();
    const token = async (scope: string) =>
      (await body(app.request('/api/tokens', json({ name: scope, scope }, { cookie })))).token as string;
    const draftToken = { authorization: `Bearer ${await token('write:draft')}` };
    const readToken = { authorization: `Bearer ${await token('read')}` };

    const res = await send('POST', '/items', { category: 'accessory', name: 'Figures' }, draftToken);
    expect(res.status).toBe(201);
    const draft = await body(res);
    expect(draft).toMatchObject({ status: 'draft', draftSource: 'mcp' });
    expect((await send('PATCH', `/items/${draft.id}`, { version: 1, notes: 'from chat' }, draftToken)).status).toBe(
      200,
    );

    const owned = await body(send('POST', '/items', { category: 'accessory' }));
    expect((await send('PATCH', `/items/${owned.id}`, { version: 1, notes: 'x' }, draftToken)).status).toBe(403);
    expect((await send('POST', '/items', { category: 'accessory', status: 'owned' }, draftToken)).status).toBe(403);
    expect((await send('POST', `/items/${draft.id}/status`, { to: 'owned', version: 2 }, draftToken)).status).toBe(403);
    expect((await send('POST', '/items', { category: 'accessory' }, readToken)).status).toBe(403);
  });

  it('creates a pack with children and reweights its cost', async () => {
    const { send } = await ownerApp();
    const hopper = (await body(send('POST', '/products', { category: 'rolling_stock', name: 'Hopper' }))).product;
    const res = await send('POST', '/items/packs', { name: 'Lot', children: [{ productId: hopper.id, quantity: 3 }] });
    expect(res.status).toBe(201);
    const { pack, children } = await body(res);
    expect(children).toHaveLength(3);
    const weighted = await body(
      send('PUT', `/items/${pack.id}/cost-weights`, [{ itemId: children[0].id, costWeight: 2 }]),
    );
    expect(weighted.children[0].costWeight).toBe(2);
    expect((await body(send('GET', `/items/${pack.id}/pack`))).children).toHaveLength(3);
  });

  it('records modifications on one item or a group, and undoes them on delete', async () => {
    const { send } = await ownerApp();
    const a = await body(send('POST', '/items', { category: 'rolling_stock', currentRoadNumber: '100' }));
    const b = await body(send('POST', '/items', { category: 'rolling_stock' }));
    const one = await send('POST', `/items/${a.id}/modifications`, {
      kind: 'renumber',
      changes: { currentRoadNumber: '101' },
    });
    expect(one.status).toBe(201);
    const mod = await body(one);
    expect((await body(send('GET', `/items/${a.id}`))).currentRoadNumber).toBe('101');

    const group = await body(
      send('POST', '/modifications', { itemIds: [a.id, b.id], kind: 'weathering', changes: { isWeathered: true } }),
    );
    expect(group.modifications).toHaveLength(2);
    expect((await body(send('GET', `/items/${a.id}/modifications`))).modifications).toHaveLength(2);
    expect((await body(send('PATCH', `/modifications/${mod.id}`, { version: 1, description: 'x' }))).version).toBe(2);
    expect((await send('DELETE', `/modifications/${mod.id}`)).status).toBe(204);
    expect((await body(send('GET', `/items/${a.id}`))).currentRoadNumber).toBe('100');
  });
});

describe('item owner routes', () => {
  it('adds owners, filters items by owner, and gives items back when one is removed', async () => {
    const { send } = await ownerApp();
    const sam = await body(send('POST', '/owners', { name: 'Sam Rivera' }));
    const car = await body(
      send('POST', '/items', { category: 'rolling_stock', name: 'Caboose', status: 'owned', ownerMemberId: sam.id }),
    );
    await send('POST', '/items', { category: 'rolling_stock', name: 'Boxcar', status: 'owned' });
    const owned = await body(send('GET', `/items?view=summary&ownerMemberId=${sam.id}`));
    expect(owned.items.map((i: { displayName: string; ownerName: string }) => [i.displayName, i.ownerName])).toEqual([
      ['Caboose', 'Sam Rivera'],
    ]);
    expect((await body(send('GET', '/items?view=summary&ownerMemberId=collection'))).items).toHaveLength(1);
    // Export CSV keeps the owner filter (Codex adversarial review of FS1): one member's list only.
    const samCsv = await (await send('GET', `/export/items.csv?ownerMemberId=${sam.id}`)).text();
    expect(samCsv).toContain('Caboose');
    expect(samCsv).not.toContain('Boxcar');
    const clubCsv = await (await send('GET', '/export/items.csv?ownerMemberId=collection')).text();
    expect(clubCsv).toContain('Boxcar');
    expect(clubCsv).not.toContain('Caboose');
    expect((await body(send('GET', '/owners'))).owners).toEqual([
      expect.objectContaining({ name: 'Sam Rivera', itemCount: 1 }),
    ]);
    expect(await body(send('DELETE', `/owners/${sam.id}`))).toEqual({ itemsReturned: 1 });
    expect((await body(send('GET', `/items/${car.id}`))).ownerMemberId).toBeNull();
  });
});
