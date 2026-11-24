// Trash and change history over HTTP (roadmap 1.11).
//
//   GET  /api/collections/:collectionId/trash             -> { items: [{ type, id, name, deletedAt, childCount? }] }
//   POST /api/collections/:collectionId/trash/restore     { type, id }
//   GET  /api/collections/:collectionId/audit             ?targetType=&targetId=&before=&limit=

import { listAudit, listTrash, restoreFromTrash } from '@railtally/core';
import type { Db } from '@railtally/db';
import { type Context, Hono } from 'hono';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';

const BASE = '/api/collections/:collectionId';

export function historyRoutes(getDb: () => Db | null) {
  const routes = new Hono<CollectionEnv>();
  const read = requireCollection(getDb, 'read');
  const write = requireCollection(getDb, 'write');
  const ctx = (c: Context<CollectionEnv>) => ({ collectionId: c.get('collection').id, actor: actorFor(c.var) });
  const num = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : undefined);

  routes.get(`${BASE}/trash`, read, (c) => c.json({ items: listTrash(c.get('db'), c.get('collection').id) }));
  routes.post(`${BASE}/trash/restore`, write, async (c) => {
    const input = ((await c.req.json().catch(() => null)) ?? {}) as { type?: unknown; id?: unknown };
    return c.json(restoreFromTrash(c.get('db'), ctx(c), String(input.type ?? ''), String(input.id ?? '')));
  });
  routes.get(`${BASE}/audit`, read, (c) =>
    c.json({
      entries: listAudit(c.get('db'), c.get('collection').id, {
        targetType: c.req.query('targetType'),
        targetId: c.req.query('targetId'),
        before: num(c.req.query('before')),
        limit: num(c.req.query('limit')),
      }),
    }),
  );

  return routes;
}
