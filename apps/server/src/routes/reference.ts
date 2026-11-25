// Reference lists over HTTP (roadmap 1.3). Thin: check access, call core, return JSON.
//
//   GET    /api/collections/:collectionId/reference/:kind             ?q=&hidden=1&manufacturerId=&scales=mine&regions=mine&category=
//   POST   /api/collections/:collectionId/reference/:kind             create
//   GET    /api/collections/:collectionId/reference/:kind/:id
//   PATCH  /api/collections/:collectionId/reference/:kind/:id         { version, ...fields }
//   DELETE /api/collections/:collectionId/reference/:kind/:id         to trash
//   POST   /api/collections/:collectionId/reference/:kind/:id/restore
//   POST   /api/collections/:collectionId/reference/:kind/:id/merge   { intoId }
//   GET    /api/collections/:collectionId/reference/:kind/:id/usage

import {
  createReference,
  deleteReference,
  getReference,
  getSettings,
  isReferenceKind,
  listReference,
  mergeReference,
  type ReferenceKind,
  referenceUsage,
  restoreReference,
  updateReference,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { type Context, Hono } from 'hono';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';

const BASE = '/api/collections/:collectionId/reference/:kind';

export function referenceRoutes(getDb: () => Db | null) {
  const routes = new Hono<CollectionEnv>();
  const read = requireCollection(getDb, 'read');
  const write = requireCollection(getDb, 'write');

  const kindOf = (c: Context<CollectionEnv>): ReferenceKind | null => {
    const kind = c.req.param('kind') ?? '';
    return isReferenceKind(kind) ? kind : null;
  };
  const ctx = (c: Context<CollectionEnv>) => ({ collectionId: c.get('collection').id, actor: actorFor(c.var) });
  const body = async (c: Context<CollectionEnv>) => (await c.req.json().catch(() => null)) as unknown;
  const unknownKind = (c: Context<CollectionEnv>) => c.json({ error: 'not_found', reason: 'unknown list' }, 404);

  routes.get(BASE, read, (c) => {
    const kind = kindOf(c);
    if (!kind) return unknownKind(c);
    const rows = listReference(c.get('db'), c.get('collection').id, kind, {
      includeHidden: c.req.query('hidden') === '1',
      query: c.req.query('q'),
      manufacturerId: c.req.query('manufacturerId'),
      category: c.req.query('category'),
      // ?scales=mine / ?regions=mine apply the collection's "My scales" / "My regions" settings.
      scales:
        c.req.query('scales') === 'mine' ? getSettings(c.get('db'), c.get('collection').id)['scales.mine'] : undefined,
      regions:
        c.req.query('regions') === 'mine'
          ? getSettings(c.get('db'), c.get('collection').id)['regions.mine']
          : undefined,
    });
    return c.json({ items: rows });
  });

  routes.post(BASE, write, async (c) => {
    const kind = kindOf(c);
    if (!kind) return unknownKind(c);
    return c.json(createReference(c.get('db'), ctx(c), kind, await body(c)), 201);
  });

  routes.get(`${BASE}/:id`, read, (c) => {
    const kind = kindOf(c);
    if (!kind) return unknownKind(c);
    return c.json(getReference(c.get('db'), c.get('collection').id, kind, c.req.param('id')));
  });

  routes.patch(`${BASE}/:id`, write, async (c) => {
    const kind = kindOf(c);
    if (!kind) return unknownKind(c);
    return c.json(updateReference(c.get('db'), ctx(c), kind, c.req.param('id'), await body(c)));
  });

  routes.delete(`${BASE}/:id`, write, (c) => {
    const kind = kindOf(c);
    if (!kind) return unknownKind(c);
    deleteReference(c.get('db'), ctx(c), kind, c.req.param('id'));
    return c.body(null, 204);
  });

  routes.post(`${BASE}/:id/restore`, write, (c) => {
    const kind = kindOf(c);
    if (!kind) return unknownKind(c);
    return c.json(restoreReference(c.get('db'), ctx(c), kind, c.req.param('id')));
  });

  routes.post(`${BASE}/:id/merge`, write, async (c) => {
    const kind = kindOf(c);
    if (!kind) return unknownKind(c);
    const input = (await body(c)) as { intoId?: unknown } | null;
    if (typeof input?.intoId !== 'string')
      return c.json({ error: 'validation_failed', fields: { intoId: ['required'] } }, 400);
    return c.json(mergeReference(c.get('db'), ctx(c), kind, c.req.param('id'), input.intoId));
  });

  routes.get(`${BASE}/:id/usage`, read, (c) => {
    const kind = kindOf(c);
    if (!kind) return unknownKind(c);
    return c.json(referenceUsage(c.get('db'), c.get('collection').id, kind, c.req.param('id')));
  });

  return routes;
}
