// Collection-level access for /api/collections/:collectionId/... routes.
//
//  - You must be a member of the collection (otherwise 404, so ids can't be probed).
//  - read:  any member;            API tokens need the `read` scope.
//  - write: owner or editor only;  API tokens need the `write` scope.
//  - write:draft: as write, but a token with only `write:draft` gets through too; the route
//    then passes `draftOnly` to core so it can only create/edit drafts (see draftOnly()).
//  - An API token only ever reaches its own collection.

import type { Actor } from '@railtally/core';
import type { Db } from '@railtally/db';
import type { MiddlewareHandler } from 'hono';
import { membershipsFor } from './auth/api-tokens.ts';
import type { AuthEnv } from './auth/routes.ts';

export interface CollectionAccess {
  id: string;
  role: 'owner' | 'editor' | 'viewer';
}

export type CollectionEnv = {
  Variables: AuthEnv['Variables'] & { collection: CollectionAccess; db: Db };
};

export function requireCollection(
  getDb: () => Db | null,
  level: 'read' | 'write:draft' | 'write',
): MiddlewareHandler<CollectionEnv> {
  return async (c, next) => {
    const db = getDb();
    if (!db) return c.json({ error: 'starting' }, 503);
    const user = c.get('user');
    if (!user)
      return c.json(
        { error: c.get('headerIdentity') ? 'not_invited' : 'unauthenticated' },
        c.get('headerIdentity') ? 403 : 401,
      );

    const collectionId = c.req.param('collectionId') ?? '';
    const token = c.get('apiToken');
    const membership = membershipsFor(db, user.id).find((m) => m.collectionId === collectionId);
    if (!membership || (token && token.collectionId !== collectionId)) {
      return c.json({ error: 'not_found' }, 404);
    }
    if (token && !token.scopes.includes(level)) {
      return c.json({ error: 'insufficient_scope', required: level }, 403);
    }
    if (level !== 'read' && membership.role === 'viewer') {
      return c.json({ error: 'forbidden', reason: 'viewers cannot change this collection' }, 403);
    }
    c.set('collection', { id: collectionId, role: membership.role });
    c.set('db', db);
    return next();
  };
}

/** Who to record in the audit log for this request. */
export function actorFor(vars: CollectionEnv['Variables']): Actor {
  const token = vars.apiToken;
  return token
    ? { kind: 'token', userId: vars.user?.id ?? null, tokenId: token.tokenId }
    : { kind: 'user', userId: vars.user?.id ?? null };
}

/** True when the request uses an API token that may only write drafts. */
export function draftOnly(vars: CollectionEnv['Variables']): boolean {
  const token = vars.apiToken;
  return token ? !token.scopes.includes('write') : false;
}
