// Online road name lookup (Wikidata) over HTTP. Off until an admin turns it on.
//
//   GET  /api/collections/:collectionId/road-lookup?q=Patapsco     -> { items: [candidate + inYourList] }
//   POST /api/collections/:collectionId/reference/road_name/:id/lookup  { qid, version }
//        -> { road, linked, notInList }   (renames to the official name, keeps yours as another name)
//   GET  /api/admin/settings                -> { onlineLookup, catalogLookup }  (instance admin, browser login)
//   PUT  /api/admin/settings  { onlineLookup?, catalogLookup? }

import { applyRoadLookup, findRoadInList, getInstallSetting, setInstallSetting } from '@railtally/core';
import type { Db } from '@railtally/db';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';
import type { AuthEnv } from '../auth/routes.ts';
import { say } from '../say.ts';
import type { UpdateCheck } from '../update-check.ts';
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
            ...say('server.lookup.onlineLookupsTurnedOff'),
          },
          409,
        );
  const failed = (c: Context<CollectionEnv>, err: unknown) => {
    if (err instanceof LookupError) return c.json({ error: 'lookup_failed', ...say(err.key, err.params) }, 502);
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
      if (!cand) return c.json({ error: 'not_found', ...say('server.lookup.wikidataHasSuchRailroad') }, 404);
      const ctx = { collectionId: c.get('collection').id, actor: actorFor(c.var) };
      return c.json(applyRoadLookup(c.get('db'), ctx, c.req.param('id'), input.version, cand));
    } catch (err) {
      return failed(c, err);
    }
  });

  return routes;
}

export function adminSettingsRoutes(getDb: () => Db | null, getUpdates: () => UpdateCheck | null = () => null) {
  const routes = new Hono<AuthEnv>();
  const admin: MiddlewareHandler<AuthEnv> = async (c, next) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'unauthenticated' }, 401);
    if (c.get('apiToken')) return c.json({ error: 'forbidden', reason: 'settings need a browser login' }, 403);
    if (!user.isInstanceAdmin) return c.json({ error: 'forbidden', reason: 'only an administrator can do this' }, 403);
    if (!getDb()) return c.json({ error: 'starting' }, 503);
    return next();
  };
  const db = () => getDb() as Db;

  const current = () => ({
    onlineLookup: getInstallSetting(db(), 'lookup.online'),
    catalogLookup: getInstallSetting(db(), 'catalog.lookup'),
    catalogSubmit: getInstallSetting(db(), 'catalog.submit'),
    updateCheck: getInstallSetting(db(), 'update.check'),
  });
  routes.get('/api/admin/settings', admin, (c) => c.json(current()));
  // What the update check last found (5.8b): administrators only, since it says what to upgrade.
  routes.get('/api/admin/update', admin, (c) => {
    const updates = getUpdates();
    if (!updates) return c.json({ enabled: false, current: null, latest: null, checkedAt: null, checking: false });
    return c.json(updates.status(db()));
  });
  routes.put('/api/admin/settings', admin, async (c) => {
    const input = (await c.req.json().catch(() => null)) as {
      onlineLookup?: unknown;
      catalogLookup?: unknown;
      catalogSubmit?: unknown;
      updateCheck?: unknown;
    } | null;
    const bad = (v: unknown) => v !== undefined && typeof v !== 'boolean';
    if (
      !input ||
      bad(input.onlineLookup) ||
      bad(input.catalogLookup) ||
      bad(input.catalogSubmit) ||
      bad(input.updateCheck) ||
      (input.onlineLookup === undefined &&
        input.catalogLookup === undefined &&
        input.catalogSubmit === undefined &&
        input.updateCheck === undefined)
    ) {
      return c.json(
        {
          error: 'validation_failed',
          fields: {
            onlineLookup: ['true or false'],
            catalogLookup: ['true or false'],
            catalogSubmit: ['true or false'],
            updateCheck: ['true or false'],
          },
        },
        400,
      );
    }
    if (typeof input.onlineLookup === 'boolean') setInstallSetting(db(), 'lookup.online', input.onlineLookup);
    if (typeof input.catalogLookup === 'boolean') setInstallSetting(db(), 'catalog.lookup', input.catalogLookup);
    if (typeof input.catalogSubmit === 'boolean') setInstallSetting(db(), 'catalog.submit', input.catalogSubmit);
    if (typeof input.updateCheck === 'boolean') {
      const was = getInstallSetting(db(), 'update.check');
      setInstallSetting(db(), 'update.check', input.updateCheck);
      // Turned on: ask now rather than within the hour (in the background; the answer is cached).
      if (input.updateCheck && !was) void getUpdates()?.tick({ force: true });
    }
    return c.json(current());
  });
  return routes;
}
