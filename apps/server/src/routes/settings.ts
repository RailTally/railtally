// Collection settings over HTTP (roadmap 1.23).
//
//   GET   /api/collections/:collectionId/settings     -> { collection, settings, install }
//   PATCH /api/collections/:collectionId/settings     { "scales.mine": [...], ... }   (owner or editor)
//   PATCH /api/collections/:collectionId              { version, name?, baseCurrency?, units?, timezone? } (owner)

import { getCollection, getInstallSetting, getSettings, updateCollection, updateSettings } from '@railtally/core';
import type { Db } from '@railtally/db';
import { type Context, Hono } from 'hono';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';

const BASE = '/api/collections/:collectionId';

export function settingsRoutes(getDb: () => Db | null) {
  const routes = new Hono<CollectionEnv>();
  const read = requireCollection(getDb, 'read');
  const write = requireCollection(getDb, 'write');
  const ctx = (c: Context<CollectionEnv>) => ({ collectionId: c.get('collection').id, actor: actorFor(c.var) });
  const body = async (c: Context<CollectionEnv>) => (await c.req.json().catch(() => null)) as unknown;

  routes.get(`${BASE}/settings`, read, (c) => {
    const id = c.get('collection').id;
    return c.json({
      collection: getCollection(c.get('db'), id),
      settings: getSettings(c.get('db'), id),
      // Install-wide switches the screens need to know about (changed by the admin only).
      install: { onlineLookup: getInstallSetting(c.get('db'), 'lookup.online') },
    });
  });
  routes.patch(`${BASE}/settings`, write, async (c) =>
    c.json({ settings: updateSettings(c.get('db'), ctx(c), await body(c)) }),
  );
  routes.patch(BASE, write, async (c) => {
    if (c.get('collection').role !== 'owner') {
      return c.json({ error: 'forbidden', reason: 'only the owner can change the collection itself' }, 403);
    }
    return c.json(updateCollection(c.get('db'), ctx(c), await body(c)));
  });
  return routes;
}
