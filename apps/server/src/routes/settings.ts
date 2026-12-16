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

/** onRegionsChanged: called after "My regions" changes, so the server can load a newly added region. */
export function settingsRoutes(
  getDb: () => Db | null,
  onRegionsChanged?: (db: Db, collectionId: string) => void,
  opts: { demo?: boolean } = {},
) {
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
      install: {
        onlineLookup: getInstallSetting(c.get('db'), 'lookup.online'),
        // A demo visitor can't search the catalogs (the demo guard refuses them), so no screen offers it.
        catalogLookup: !opts.demo && getInstallSetting(c.get('db'), 'catalog.lookup'),
        // As stored: sending also needs catalogLookup on (docs/community-catalog.md §6.2).
        // A demo install never sends to the catalog, so its screens never offer to.
        catalogSubmit: !opts.demo && getInstallSetting(c.get('db'), 'catalog.submit'),
        // Whether this install has a submit key (made on its first send): only yes or no, never the key.
        catalogSent: getInstallSetting(c.get('db'), 'catalog.submitter') !== null,
        updateCheck: getInstallSetting(c.get('db'), 'update.check'),
      },
    });
  });
  routes.patch(`${BASE}/settings`, write, async (c) => {
    const input = await body(c);
    const settings = updateSettings(c.get('db'), ctx(c), input);
    // A newly added region loads its railways and locomotive models now (a few seconds).
    if (input && typeof input === 'object' && 'regions.mine' in input) {
      onRegionsChanged?.(c.get('db'), c.get('collection').id);
    }
    return c.json({ settings });
  });
  routes.patch(BASE, write, async (c) => {
    if (c.get('collection').role !== 'owner') {
      return c.json({ error: 'forbidden', reason: 'only the owner can change the collection itself' }, 403);
    }
    return c.json(updateCollection(c.get('db'), ctx(c), await body(c)));
  });
  return routes;
}
