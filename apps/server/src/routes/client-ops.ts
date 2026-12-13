// The offline outbox over HTTP (roadmap 3.4). Show mode sends each op once it's back
// online; a retried op returns the same result instead of creating a duplicate.
//
//   POST /api/collections/:collectionId/client-ops   { clientOpId, kind, data } -> result

import { applyClientOp } from '@railtally/core';
import type { Db } from '@railtally/db';
import { Hono } from 'hono';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';

const BASE = '/api/collections/:collectionId';

export function clientOpRoutes(getDb: () => Db | null) {
  const routes = new Hono<CollectionEnv>();
  const write = requireCollection(getDb, 'write');
  routes.post(`${BASE}/client-ops`, write, async (c) => {
    const body = await c.req.json().catch(() => null);
    const result = applyClientOp(c.get('db'), { collectionId: c.get('collection').id, actor: actorFor(c.var) }, body);
    // serverAt: when the op was first applied (the server's clock, the same on a retry), so the
    // phone can tell whether a show copy made later should have its items (Codex reviews of W7).
    return c.json({ ...result, serverAt: result.appliedAt }, result.replayed ? 200 : 201);
  });
  return routes;
}
