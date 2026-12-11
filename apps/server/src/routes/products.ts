// Products over HTTP (roadmap 1.4).
//
//   GET    /api/collections/:collectionId/products            ?category=&manufacturerId=&catalogNumber=&limit=&offset=
//   GET    /api/collections/:collectionId/products/barcode/:value
//   POST   /api/collections/:collectionId/products            -> { product, warnings }
//   GET    /api/collections/:collectionId/products/:id
//   PATCH  /api/collections/:collectionId/products/:id        { version, ...fields } -> { product, warnings }
//   DELETE /api/collections/:collectionId/products/:id
//   POST   /api/collections/:collectionId/products/:id/restore
//   POST   /api/collections/:collectionId/products/:id/identifiers          -> { identifier, warnings }
//   DELETE /api/collections/:collectionId/products/:id/identifiers/:identifierId
//   PUT    /api/collections/:collectionId/products/:id/contents             [{ childProductId | newPiece: { name, catalogNumber }, quantity }]

import {
  addIdentifier,
  createProduct,
  deleteProduct,
  findProductsByBarcode,
  getProduct,
  listProducts,
  removeIdentifier,
  restoreProduct,
  setProductContents,
  updateProduct,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { CATEGORIES } from '@railtally/shared';
import { type Context, Hono } from 'hono';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';

const BASE = '/api/collections/:collectionId/products';

export function productRoutes(getDb: () => Db | null) {
  const routes = new Hono<CollectionEnv>();
  const read = requireCollection(getDb, 'read');
  const write = requireCollection(getDb, 'write');
  const ctx = (c: Context<CollectionEnv>) => ({ collectionId: c.get('collection').id, actor: actorFor(c.var) });
  const body = async (c: Context<CollectionEnv>) => (await c.req.json().catch(() => null)) as unknown;
  const num = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : undefined);

  routes.get(BASE, read, (c) => {
    const category = c.req.query('category');
    const items = listProducts(c.get('db'), c.get('collection').id, {
      category: (CATEGORIES as readonly string[]).includes(category ?? '')
        ? (category as (typeof CATEGORIES)[number])
        : undefined,
      manufacturerId: c.req.query('manufacturerId'),
      catalogNumber: c.req.query('catalogNumber'),
      limit: num(c.req.query('limit')),
      offset: num(c.req.query('offset')),
    });
    return c.json({ items });
  });

  routes.get(`${BASE}/barcode/:value`, read, (c) =>
    c.json({ items: findProductsByBarcode(c.get('db'), c.get('collection').id, c.req.param('value')) }),
  );

  routes.post(BASE, write, async (c) => c.json(createProduct(c.get('db'), ctx(c), await body(c)), 201));
  routes.get(`${BASE}/:id`, read, (c) => c.json(getProduct(c.get('db'), c.get('collection').id, c.req.param('id'))));
  routes.patch(`${BASE}/:id`, write, async (c) =>
    c.json(updateProduct(c.get('db'), ctx(c), c.req.param('id'), await body(c))),
  );
  routes.delete(`${BASE}/:id`, write, (c) => {
    deleteProduct(c.get('db'), ctx(c), c.req.param('id'));
    return c.body(null, 204);
  });
  routes.post(`${BASE}/:id/restore`, write, (c) => c.json(restoreProduct(c.get('db'), ctx(c), c.req.param('id'))));
  routes.post(`${BASE}/:id/identifiers`, write, async (c) =>
    c.json(addIdentifier(c.get('db'), ctx(c), c.req.param('id'), await body(c)), 201),
  );
  routes.delete(`${BASE}/:id/identifiers/:identifierId`, write, (c) => {
    removeIdentifier(c.get('db'), ctx(c), c.req.param('id'), c.req.param('identifierId'));
    return c.body(null, 204);
  });
  routes.put(`${BASE}/:id/contents`, write, async (c) =>
    c.json(setProductContents(c.get('db'), ctx(c), c.req.param('id'), await body(c))),
  );

  return routes;
}
