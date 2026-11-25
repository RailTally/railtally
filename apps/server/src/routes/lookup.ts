// Online road name lookup (Wikidata) over HTTP. Off until an admin turns it on.
//
//   GET  /api/collections/:collectionId/road-lookup?q=Patapsco     -> { items: [candidate + inYourList] }
//   POST /api/collections/:collectionId/reference/road_name/:id/lookup  { qid, version }
//        -> { road, linked, notInList }   (renames to the official name, keeps yours as another name)
//   GET  /api/admin/settings                -> { onlineLookup }       (instance admin, browser login)
//   PUT  /api/admin/settings  { onlineLookup }

import { applyRoadLookup, findRoadInList, getInstallSetting, setInstallSetting } from '@railtally/core';
import type { Db } from '@railtally/db';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';
import type { AuthEnv } from '../auth/routes.ts';
import { LookupError, type WikidataClient } from '../wikidata.ts';

const BASE = '/api/collections/:collectionId';

export function lookupRoutes(getDb: () => Db | null, getClient: () => WikidataClient) {
  const routes = new Hono<CollectionEnv>();
  const write = requireCollection(getDb, 'write');

  const off = (c: Context<CollectionEnv>) =>
    getInstallSetting(c.get('db'), 'lookup.online')
      ? null
      : c.json(
          {
            error: 'lookup_off',
            message: 'Online lookups are turned off. The administrator can turn them on in Settings.',
          },
          409,
        );
  const failed = (c: Context<CollectionEnv>, err: unknown) => {
    if (err instanceof LookupError) return c.json({ error: 'lookup_failed', message: err.message }, 502);
    throw err;
  };

  routes.get(`${BASE}/road-lookup`, write, async (c) => {
    const stop = off(c);
    if (stop) return stop;
    const q = (c.req.query('q') ?? '').trim();
    if (q.length < 2 || q.length > 100) {
      return c.json({ error: 'validation_failed', fields: { q: ['type 2 to 100 characters'] } }, 400);
    }
    try {
      const found = await getClient().searchRoads(q);
      const collectionId = c.get('collection').id;
      return c.json({
        items: found.map((cand) => {
          const mine = findRoadInList(c.get('db'), collectionId, cand);
          return { ...cand, inYourList: mine ? { id: mine.id, name: mine.name } : null };
        }),
      });
    } catch (err) {
      return failed(c, err);
    }
  });

  routes.post(`${BASE}/reference/road_name/:id/lookup`, write, async (c) => {
    const stop = off(c);
    if (stop) return stop;
    const input = (await c.req.json().catch(() => null)) as { qid?: unknown; version?: unknown } | null;
    if (typeof input?.qid !== 'string' || !/^Q\d+$/.test(input.qid) || typeof input.version !== 'number') {
      return c.json({ error: 'validation_failed', fields: { qid: ['required'], version: ['required'] } }, 400);
    }
    try {
      // Fetch it again rather than trusting details sent by the browser.
      const cand = await getClient().getRoad(input.qid);
      if (!cand) return c.json({ error: 'not_found', message: 'Wikidata has no such railroad.' }, 404);
      const ctx = { collectionId: c.get('collection').id, actor: actorFor(c.var) };
      return c.json(applyRoadLookup(c.get('db'), ctx, c.req.param('id'), input.version, cand));
    } catch (err) {
      return failed(c, err);
    }
  });

  return routes;
}

export function adminSettingsRoutes(getDb: () => Db | null) {
  const routes = new Hono<AuthEnv>();
  const admin: MiddlewareHandler<AuthEnv> = async (c, next) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'unauthenticated' }, 401);
    if (c.get('apiToken')) return c.json({ error: 'forbidden', reason: 'settings need a browser login' }, 403);
    if (!user.isInstanceAdmin) return c.json({ error: 'forbidden', reason: 'only the administrator can do this' }, 403);
    if (!getDb()) return c.json({ error: 'starting' }, 503);
    return next();
  };
  const db = () => getDb() as Db;

  routes.get('/api/admin/settings', admin, (c) => c.json({ onlineLookup: getInstallSetting(db(), 'lookup.online') }));
  routes.put('/api/admin/settings', admin, async (c) => {
    const input = (await c.req.json().catch(() => null)) as { onlineLookup?: unknown } | null;
    if (typeof input?.onlineLookup !== 'boolean') {
      return c.json({ error: 'validation_failed', fields: { onlineLookup: ['true or false'] } }, 400);
    }
    return c.json({ onlineLookup: setInstallSetting(db(), 'lookup.online', input.onlineLookup) });
  });
  return routes;
}
