import { schema } from '@railtally/db';
import { afterEach, describe, expect, it } from 'vitest';
import { body, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

describe('product routes', () => {
  it('create with warnings, add a barcode, look it up, set contents', async () => {
    const { send } = await ownerApp();
    const maker = await body(send('POST', '/reference/manufacturer', { name: 'Atlas' }));
    const first = await send('POST', '/products', {
      category: 'locomotive',
      name: 'GP38-2',
      manufacturerId: maker.id,
      catalogNumber: '40004747',
    });
    expect(first.status).toBe(201);
    const { product } = await body(first);
    const dupe = await body(
      send('POST', '/products', {
        category: 'locomotive',
        name: 'Dup',
        manufacturerId: maker.id,
        catalogNumber: '4000 4747',
      }),
    );
    expect(dupe.warnings[0]).toMatchObject({ code: 'possible_duplicate', productIds: [product.id] });

    expect(
      (await send('POST', `/products/${product.id}/identifiers`, { kind: 'upc', value: '012345678905' })).status,
    ).toBe(201);
    const found = await body(send('GET', '/products/barcode/0012345678905'));
    expect(found.items.map((p: { id: string }) => p.id)).toEqual([product.id]);

    const set = (await body(send('POST', '/products', { category: 'rolling_stock', name: 'Set' }))).product;
    const contents = await body(
      send('PUT', `/products/${set.id}/contents`, [{ childProductId: product.id, quantity: 2 }]),
    );
    expect(contents.contents).toHaveLength(1);

    const patched = await send('PATCH', `/products/${product.id}`, { version: 1, name: 'GP38-2 BNSF' });
    expect((await body(patched)).product.version).toBe(2);
    expect((await send('GET', '/products?category=locomotive')).status).toBe(200);
  });

  it('keeps products inside their collection', async () => {
    const { app, send, db, userId, cookie } = await ownerApp();
    const club = db.insert(schema.collections).values({ name: 'Club', baseCurrency: 'USD' }).returning().get();
    db.insert(schema.memberships).values({ collectionId: club.id, userId, role: 'owner' }).run();
    const { product } = await body(send('POST', '/products', { category: 'structure', name: 'Station' }));
    expect((await send('GET', `/products/${product.id}`)).status).toBe(200);
    // Same user, member of both: the product does not exist under the club's address.
    const elsewhere = await app.request(`/api/collections/${club.id}/products/${product.id}`, { headers: { cookie } });
    expect(elsewhere.status).toBe(404);
  });
});
