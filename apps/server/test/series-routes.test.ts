import { afterEach, describe, expect, it } from 'vitest';
import { body, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

describe('series routes', () => {
  it('lists series with progress, adds pasted entries, links cars and filters items', async () => {
    const { send } = await ownerApp();
    const states = await body(send('POST', '/reference/series', { name: 'State Cars' }));
    const pasted = await body(
      send('POST', `/series/${states.id}/entries/paste`, { text: '14 Ohio\n15 Louisiana', dryRun: true }),
    );
    expect(pasted.added).toEqual(['#14 Ohio', '#15 Louisiana']);
    expect((await body(send('GET', `/series/${states.id}`))).entries).toHaveLength(0);
    await send('POST', `/series/${states.id}/entries/paste`, { text: '14 Ohio\n15 Louisiana' });
    const special = await send('POST', `/series/${states.id}/entries`, {
      number: 'DC',
      label: 'District of Columbia',
      kind: 'special',
    });
    expect(special.status).toBe(201);

    const { product } = await body(send('POST', '/products', { category: 'rolling_stock', name: 'Ohio' }));
    const item = await body(send('POST', '/items', { productId: product.id, status: 'owned' }));
    const detail = await body(send('GET', `/series/${states.id}`));
    const ohio = detail.entries.find((e: { entry: { number: string } }) => e.entry.number === '14').entry;
    expect((await send('POST', `/series-entries/${ohio.id}/products`, { productId: product.id })).status).toBe(200);
    expect((await send('POST', `/series-entries/${ohio.id}/products`, {})).status).toBe(400);

    const list = await body(send('GET', '/series'));
    expect(list.series[0]).toMatchObject({
      name: 'State Cars',
      regular: { total: 2, have: 1, missing: 1 },
      special: { total: 1 },
    });
    expect((await body(send('GET', `/products/${product.id}/series`))).series).toMatchObject([
      { seriesName: 'State Cars', number: '14', label: 'Ohio' },
    ]);
    const filtered = await body(send('GET', `/items?seriesId=${states.id}`));
    expect(filtered.items.map((i: { id: string }) => i.id)).toEqual([item.id]);

    const edited = await send('PATCH', `/series-entries/${ohio.id}`, { label: 'Ohio!', version: ohio.version });
    expect(edited.status).toBe(200);
    expect((await send('DELETE', `/series-entries/${ohio.id}/products/${product.id}`)).status).toBe(204);
    expect((await send('DELETE', `/series-entries/${ohio.id}`)).status).toBe(204);
    expect((await send('POST', `/series-entries/${ohio.id}/restore`)).status).toBe(200);
  });

  it('puts a car at a number from the item form and takes it out again', async () => {
    const { send } = await ownerApp();
    const states = await body(send('POST', '/reference/series', { name: 'State Cars' }));
    const { product } = await body(send('POST', '/products', { category: 'rolling_stock', name: 'Ohio' }));
    const placed = await send('PUT', `/products/${product.id}/series/${states.id}`, { number: '14' });
    expect(placed.status).toBe(200);
    expect(await body(placed)).toMatchObject({
      created: true,
      movedFrom: null,
      entry: { number: '14', label: 'Ohio' },
    });
    const moved = await body(send('PUT', `/products/${product.id}/series/${states.id}`, { number: '15' }));
    expect(moved).toMatchObject({ created: true, movedFrom: '#14 Ohio' });
    expect((await send('PUT', `/products/${product.id}/series/${states.id}`, { bogus: 1 })).status).toBe(400);
    expect((await send('DELETE', `/products/${product.id}/series/${states.id}`)).status).toBe(204);
    expect((await body(send('GET', `/products/${product.id}/series`))).series).toEqual([]);
  });
});
