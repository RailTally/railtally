// Orders over HTTP (roadmap 1.9).
//
//   GET    /api/collections/:collectionId/orders              ?direction=&status=&retailerId=&limit=&offset=&view=summary
//   POST   /api/collections/:collectionId/orders              { orderedOn, currency, lines?, ... } -> order (201)
//   POST   /api/collections/:collectionId/orders/sales        { retailerId?, orderedOn, lines: [{ itemId, priceMinor }], fees… } -> sale (201), items sold
//   GET    /api/collections/:collectionId/orders/:id          -> order with lines, payments, balance, warnings
//   PATCH  /api/collections/:collectionId/orders/:id          { version, ...fields, lines? }
//   DELETE /api/collections/:collectionId/orders/:id
//   POST   /api/collections/:collectionId/orders/:id/restore
//   POST   /api/collections/:collectionId/orders/:id/payments { kind, paidOn, amountMinor, currency?, method?, note? }
//   PATCH  /api/collections/:collectionId/orders/:id/payments/:paymentId { paidOn?, amountMinor?, reference?, receiptLinkId?, method?, note?, orderLineId?, leftOutOfSpending? }
//   DELETE /api/collections/:collectionId/orders/:id/payments/:paymentId

import {
  addPayment,
  approveDraftOrder,
  billItems,
  createOrder,
  deleteOrder,
  discardDraftOrder,
  getOrder,
  listOrderSummaries,
  listOrders,
  onceByRequest,
  recordSale,
  removePayment,
  restoreOrder,
  updateOrder,
  updatePayment,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { ORDER_DIRECTIONS, ORDER_STATUSES } from '@railtally/shared';
import { type Context, Hono } from 'hono';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';
import { onceRequest } from '../request-once.ts';
import { say } from '../say.ts';

const BASE = '/api/collections/:collectionId/orders';

const oneOf = <T extends string>(list: readonly T[], v: string | undefined): T | undefined =>
  (list as readonly string[]).includes(v ?? '') ? (v as T) : undefined;

export function orderRoutes(getDb: () => Db | null) {
  const routes = new Hono<CollectionEnv>();
  const read = requireCollection(getDb, 'read');
  const write = requireCollection(getDb, 'write');
  const ctx = (c: Context<CollectionEnv>) => ({ collectionId: c.get('collection').id, actor: actorFor(c.var) });
  const body = async (c: Context<CollectionEnv>) => (await c.req.json().catch(() => null)) as unknown;
  const num = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : undefined);

  routes.get(BASE, read, (c) => {
    // ?view=summary adds retailer name, line counts and balance due for the list screen.
    const list = c.req.query('view') === 'summary' ? listOrderSummaries : listOrders;
    return c.json({
      items: list(c.get('db'), c.get('collection').id, {
        direction: oneOf(ORDER_DIRECTIONS, c.req.query('direction')),
        status: oneOf(ORDER_STATUSES, c.req.query('status')),
        retailerId: c.req.query('retailerId'),
        limit: num(c.req.query('limit')),
        offset: num(c.req.query('offset')),
      }),
    });
  });
  // A retry with the same Idempotency-Key (its reply was lost) gets the first answer (W12).
  routes.post(BASE, write, async (c) => {
    const b = await body(c);
    return c.json(
      onceByRequest(c.get('db'), ctx(c), onceRequest(c, b), 'order', (db) => createOrder(db, ctx(c), b)),
      201,
    );
  });
  routes.post(`${BASE}/sales`, write, async (c) => {
    const b = await body(c);
    return c.json(
      onceByRequest(c.get('db'), ctx(c), onceRequest(c, b), 'sale', (db) => recordSale(db, ctx(c), b)),
      201,
    );
  });
  routes.get(`${BASE}/:id`, read, (c) => c.json(getOrder(c.get('db'), c.get('collection').id, c.req.param('id'))));
  routes.patch(`${BASE}/:id`, write, async (c) =>
    c.json(updateOrder(c.get('db'), ctx(c), c.req.param('id'), await body(c))),
  );
  // Approving or discarding a draft order (made by Claude) is for a person in the app, never
  // a token: Claude makes drafts, people approve them (decided 2026-11-27).
  const person = (c: Context<CollectionEnv>) =>
    c.get('apiToken') ? c.json({ error: 'forbidden', ...say('server.orders.approveDraftsRailtallyApp') }, 403) : null;
  routes.delete(`${BASE}/:id`, write, (c) => {
    // Deleting a draft order is discarding it (adversarial review 2026-12-09 #4).
    if (getOrder(c.get('db'), c.get('collection').id, c.req.param('id')).status === 'draft') {
      const no = person(c);
      if (no) return no;
    }
    deleteOrder(c.get('db'), ctx(c), c.req.param('id'));
    return c.body(null, 204);
  });
  routes.post(
    `${BASE}/:id/approve`,
    write,
    async (c) => person(c) ?? c.json(approveDraftOrder(c.get('db'), ctx(c), c.req.param('id'), await body(c))),
  );
  routes.post(`${BASE}/:id/discard`, write, (c) => {
    const no = person(c);
    if (no) return no;
    discardDraftOrder(c.get('db'), ctx(c), c.req.param('id'));
    return c.body(null, 204);
  });
  routes.post(`${BASE}/:id/restore`, write, (c) => c.json(restoreOrder(c.get('db'), ctx(c), c.req.param('id'))));
  // Items preordered on other orders, billed on this one: their lines (and deposits) move here.
  routes.post(`${BASE}/:id/bill`, write, async (c) => {
    const input = (await body(c)) as { items?: unknown } | null;
    const target = { kind: 'existing', orderId: c.req.param('id') };
    return c.json(billItems(c.get('db'), ctx(c), { items: input?.items, target }));
  });
  routes.post(`${BASE}/:id/payments`, write, async (c) =>
    c.json(addPayment(c.get('db'), ctx(c), c.req.param('id'), await body(c)), 201),
  );
  routes.patch(`${BASE}/:id/payments/:paymentId`, write, async (c) =>
    c.json(updatePayment(c.get('db'), ctx(c), c.req.param('id'), c.req.param('paymentId'), await body(c))),
  );
  routes.delete(`${BASE}/:id/payments/:paymentId`, write, (c) =>
    c.json(removePayment(c.get('db'), ctx(c), c.req.param('id'), c.req.param('paymentId'))),
  );
  return routes;
}
