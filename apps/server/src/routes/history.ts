// Trash and change history over HTTP (roadmap 1.11).
//
//   GET  /api/collections/:collectionId/trash             -> { items: [{ type, id, name, deletedAt, childCount? }] }
//   POST /api/collections/:collectionId/trash/restore     { type, id }
//   POST /api/collections/:collectionId/trash/purge       { type, id }  delete forever (owner, browser only)
//   POST /api/collections/:collectionId/trash/empty       -> { deleted, kept }  (owner, browser only)
//   GET  /api/collections/:collectionId/audit             ?targetType=&targetId=&before=&limit=

import {
  emptyTrash,
  fileInUse,
  listAudit,
  listTrash,
  type PurgeResult,
  purgeFromTrash,
  restoreFromTrash,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { type Context, Hono } from 'hono';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';
import type { FileStore } from '../files/store.ts';
import { say } from '../say.ts';

const BASE = '/api/collections/:collectionId';

export function historyRoutes(getDb: () => Db | null, getStore: () => FileStore | null = () => null) {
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
  // Permanent delete (maintainer picks 2026-11-27): collection owners, signed in through the
  // browser. API tokens (and so Claude) never can.
  const ownerInBrowser = (c: Context<CollectionEnv>) =>
    c.get('apiToken')
      ? c.json({ error: 'forbidden', ...say('server.history.emptyTrashRailtallyApp') }, 403)
      : c.get('collection').role !== 'owner'
        ? c.json({ error: 'forbidden', ...say('server.history.collectionOwnerDeleteThings') }, 403)
        : null;
  const removeFiles = async (c: Context<CollectionEnv>, result: PurgeResult) => {
    const store = getStore();
    const db = c.get('db');
    let filesRemoved = 0;
    for (const sha of result.filesToRemove) {
      // Checked again under the file's lock: another collection may have just stored the same file.
      if (await store?.removeUnused(sha, () => fileInUse(db, sha)).catch(() => false)) filesRemoved++;
    }
    return { deleted: result.deleted, kept: result.kept, filesRemoved };
  };
  routes.post(`${BASE}/trash/purge`, write, async (c) => {
    const refused = ownerInBrowser(c);
    if (refused) return refused;
    const input = ((await c.req.json().catch(() => null)) ?? {}) as { type?: unknown; id?: unknown };
    const result = purgeFromTrash(c.get('db'), ctx(c), String(input.type ?? ''), String(input.id ?? ''));
    return c.json(await removeFiles(c, result));
  });
  routes.post(`${BASE}/trash/empty`, write, async (c) => {
    const refused = ownerInBrowser(c);
    if (refused) return refused;
    return c.json(await removeFiles(c, emptyTrash(c.get('db'), ctx(c))));
  });

  routes.get(`${BASE}/audit`, read, (c) =>
    c.json({
      entries: listAudit(c.get('db'), c.get('collection').id, {
        targetType: c.req.query('targetType'),
        targetId: c.req.query('targetId'),
        before: num(c.req.query('before')),
        beforeId: c.req.query('beforeId')?.slice(0, 60) || undefined,
        limit: num(c.req.query('limit')),
      }),
    }),
  );

  return routes;
}
