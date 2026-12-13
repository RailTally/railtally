// Track lots over HTTP (roadmap 1.8).
//
//   GET  /api/collections/:collectionId/track                       -> { lots: [{ itemId, name, buckets, totalPieces, ... }] }
//   POST /api/collections/:collectionId/track/lots                  { productId } | { product, contents? } -> { lot, created }
//   GET  /api/collections/:collectionId/items/:id/track             -> { item, piecesPerPack, balance, totalPieces, movements }
//   POST /api/collections/:collectionId/items/:id/track/movements   { occurredOn, from?, to?, pieces | packs, reason, note? }
//   POST /api/collections/:collectionId/items/:id/track/open        { occurredOn, packs?, fromBucket? } -> { lots: [...] }
//   POST /api/collections/:collectionId/items/:id/track/undo        removes the last recorded entry -> lot
//   POST /api/collections/:collectionId/items/:id/track/sell        { occurredOn, pieces, priceMinor, retailerId?, feesMinor? } -> sale order
//   POST /api/collections/:collectionId/items/:id/track/buy         { occurredOn, packs | pieces, priceMinor, retailerId?, orderNumber? } -> purchase order

import {
  buyTrackPieces,
  getTrackLot,
  listTrackLots,
  onceByRequest,
  openTrackPacks,
  recordTrackMovement,
  sellTrackPieces,
  trackLotFor,
  undoLastMovement,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { type Context, Hono } from 'hono';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';
import { onceRequest } from '../request-once.ts';

const BASE = '/api/collections/:collectionId/items/:id/track';

export function trackRoutes(getDb: () => Db | null) {
  const routes = new Hono<CollectionEnv>();
  const read = requireCollection(getDb, 'read');
  const write = requireCollection(getDb, 'write');
  const ctx = (c: Context<CollectionEnv>) => ({ collectionId: c.get('collection').id, actor: actorFor(c.var) });
  const body = async (c: Context<CollectionEnv>) => (await c.req.json().catch(() => null)) as unknown;

  routes.get('/api/collections/:collectionId/track', read, (c) =>
    c.json({ lots: listTrackLots(c.get('db'), c.get('collection').id) }),
  );
  routes.post('/api/collections/:collectionId/track/lots', write, async (c) =>
    c.json(trackLotFor(c.get('db'), ctx(c), await body(c)), 201),
  );
  routes.get(BASE, read, (c) => c.json(getTrackLot(c.get('db'), c.get('collection').id, c.req.param('id'))));
  routes.post(`${BASE}/movements`, write, async (c) => {
    const b = await body(c);
    const run = (db: Db) => recordTrackMovement(db, ctx(c), c.req.param('id'), b);
    return c.json(onceByRequest(c.get('db'), ctx(c), onceRequest(c, b), 'track_movements', run), 201);
  });
  routes.post(`${BASE}/open`, write, async (c) => {
    const b = await body(c);
    const run = (db: Db) => ({ lots: openTrackPacks(db, ctx(c), c.req.param('id'), b) });
    return c.json(onceByRequest(c.get('db'), ctx(c), onceRequest(c, b), 'track_open', run), 201);
  });
  routes.post(`${BASE}/sell`, write, async (c) => {
    const b = await body(c);
    const run = (db: Db) => sellTrackPieces(db, ctx(c), c.req.param('id'), b);
    return c.json(onceByRequest(c.get('db'), ctx(c), onceRequest(c, b), 'track_sell', run), 201);
  });
  routes.post(`${BASE}/buy`, write, async (c) => {
    const b = await body(c);
    const run = (db: Db) => buyTrackPieces(db, ctx(c), c.req.param('id'), b);
    return c.json(onceByRequest(c.get('db'), ctx(c), onceRequest(c, b), 'track_buy', run), 201);
  });
  routes.post(`${BASE}/undo`, write, (c) => c.json(undoLastMovement(c.get('db'), ctx(c), c.req.param('id'))));
  return routes;
}
