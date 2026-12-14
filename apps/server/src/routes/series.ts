// Series checklists over HTTP (roadmap 6.3 SR3). Thin: check access, call core, return JSON.
// A series itself is a list entry (reference kind `series`): create, rename, hide, merge and
// trash it through /reference/series.
//
//   GET    /api/collections/:collectionId/series                              -> { series } with progress
//   GET    /api/collections/:collectionId/series/:id                          -> progress, releases, items, total paid
//   POST   /api/collections/:collectionId/series/:id/entries                  { number?, label, kind?, note?, position? } (201)
//   POST   /api/collections/:collectionId/series/:id/entries/paste            { text, kind?, note?, dryRun? } -> { added, skipped, problems }
//   PATCH  /api/collections/:collectionId/series-entries/:entryId             { version, ...fields }
//   DELETE /api/collections/:collectionId/series-entries/:entryId             to trash
//   POST   /api/collections/:collectionId/series-entries/:entryId/restore
//   POST   /api/collections/:collectionId/series-entries/:entryId/products    { productId } -> { linkId }
//   DELETE /api/collections/:collectionId/series-entries/:entryId/products/:productId
//   GET    /api/collections/:collectionId/products/:productId/series          -> { series } ("#14 of State Cars")
//   PUT    /api/collections/:collectionId/products/:productId/series/:seriesId { number?, label? } -> { entry, created, movedFrom }
//   DELETE /api/collections/:collectionId/products/:productId/series/:seriesId  takes the car out of that series

import {
  createSeriesEntry,
  deleteSeriesEntry,
  linkSeriesProduct,
  listSeriesOverview,
  pasteSeriesEntries,
  removeProductFromSeries,
  restoreSeriesEntry,
  seriesDetail,
  seriesOfProduct,
  setProductSeriesPlace,
  unlinkSeriesProduct,
  updateSeriesEntry,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { type Context, Hono } from 'hono';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';

const BASE = '/api/collections/:collectionId/series';
const ENTRY = '/api/collections/:collectionId/series-entries/:entryId';

export function seriesRoutes(getDb: () => Db | null) {
  const routes = new Hono<CollectionEnv>();
  const read = requireCollection(getDb, 'read');
  const write = requireCollection(getDb, 'write');
  const ctx = (c: Context<CollectionEnv>) => ({ collectionId: c.get('collection').id, actor: actorFor(c.var) });
  const body = async (c: Context<CollectionEnv>) => (await c.req.json().catch(() => null)) as unknown;

  routes.get(BASE, read, (c) => c.json({ series: listSeriesOverview(c.get('db'), c.get('collection').id) }));
  routes.get(`${BASE}/:id`, read, (c) => c.json(seriesDetail(c.get('db'), c.get('collection').id, c.req.param('id'))));
  routes.post(`${BASE}/:id/entries`, write, async (c) =>
    c.json(createSeriesEntry(c.get('db'), ctx(c), c.req.param('id'), await body(c)), 201),
  );
  routes.post(`${BASE}/:id/entries/paste`, write, async (c) =>
    c.json(pasteSeriesEntries(c.get('db'), ctx(c), c.req.param('id'), await body(c))),
  );

  routes.patch(ENTRY, write, async (c) =>
    c.json(updateSeriesEntry(c.get('db'), ctx(c), c.req.param('entryId'), await body(c))),
  );
  routes.delete(ENTRY, write, (c) => {
    deleteSeriesEntry(c.get('db'), ctx(c), c.req.param('entryId'));
    return c.body(null, 204);
  });
  routes.post(`${ENTRY}/restore`, write, (c) =>
    c.json(restoreSeriesEntry(c.get('db'), ctx(c), c.req.param('entryId'))),
  );
  routes.post(`${ENTRY}/products`, write, async (c) => {
    const input = (await body(c)) as { productId?: unknown } | null;
    if (typeof input?.productId !== 'string')
      return c.json({ error: 'validation_failed', fields: { productId: ['required'] } }, 400);
    return c.json(linkSeriesProduct(c.get('db'), ctx(c), c.req.param('entryId'), input.productId));
  });
  routes.delete(`${ENTRY}/products/:productId`, write, (c) => {
    unlinkSeriesProduct(c.get('db'), ctx(c), c.req.param('entryId'), c.req.param('productId'));
    return c.body(null, 204);
  });

  const OF = '/api/collections/:collectionId/products/:productId/series';
  routes.get(OF, read, (c) =>
    c.json({ series: seriesOfProduct(c.get('db'), c.get('collection').id, c.req.param('productId')) }),
  );
  routes.put(`${OF}/:seriesId`, write, async (c) =>
    c.json(
      setProductSeriesPlace(c.get('db'), ctx(c), c.req.param('productId'), c.req.param('seriesId'), await body(c)),
    ),
  );
  routes.delete(`${OF}/:seriesId`, write, (c) => {
    removeProductFromSeries(c.get('db'), ctx(c), c.req.param('productId'), c.req.param('seriesId'));
    return c.body(null, 204);
  });

  return routes;
}
