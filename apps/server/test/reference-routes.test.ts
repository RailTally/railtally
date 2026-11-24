import { schema } from '@railtally/db';
import { afterEach, describe, expect, it } from 'vitest';
import { createSession } from '../src/auth/accounts.ts';
import { body, cookieHeader, cookiesFrom, json, runCleanups, SETUP_TOKEN, testApp } from './helpers.ts';

afterEach(runCleanups);

const ORIGIN = { origin: 'http://localhost:8080' };

async function withOwner() {
  const t = testApp();
  const res = await t.app.request(
    '/api/setup',
    json({
      setupToken: SETUP_TOKEN,
      method: 'local',
      username: 'ada',
      password: 'a long enough password',
      collectionName: 'Trains',
      baseCurrency: 'USD',
    }),
  );
  const created = await body(res);
  const cookie = cookieHeader(cookiesFrom(res));
  const base = `/api/collections/${created.collection.id}/reference`;
  const send = (method: string, path: string, payload?: unknown, headers: Record<string, string> = { cookie }) =>
    t.app.request(`${base}${path}`, {
      method,
      headers: { ...ORIGIN, ...headers, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
  return { ...t, cookie, base, send, collectionId: created.collection.id as string, userId: created.user.id as string };
}

describe('reference routes', () => {
  it('create, list, edit, merge, trash and restore over HTTP', async () => {
    const { send } = await withOwner();
    const mtl = await body(send('POST', '/manufacturer', { name: 'Micro-Trains Line', aliases: ['MTL'] }));
    expect(mtl).toMatchObject({ name: 'Micro-Trains Line', version: 1 });

    const dupe = await send('POST', '/manufacturer', { name: 'micro trains line' });
    expect(dupe.status).toBe(409);
    expect(await body(dupe)).toMatchObject({ error: 'name_taken', existingId: mtl.id });

    const other = await body(send('POST', '/manufacturer', { name: 'Kadee Micro-trains' }));
    expect((await body(send('GET', '/manufacturer?q=kadee'))).items).toHaveLength(1);

    const edited = await send('PATCH', `/manufacturer/${mtl.id}`, { version: 1, country: 'US' });
    expect(await body(edited)).toMatchObject({ country: 'US', version: 2 });
    const stale = await send('PATCH', `/manufacturer/${mtl.id}`, { version: 1, country: 'CA' });
    expect(stale.status).toBe(409);
    expect(await body(stale)).toMatchObject({ error: 'version_conflict', currentVersion: 2 });

    const merged = await body(send('POST', `/manufacturer/${other.id}/merge`, { intoId: mtl.id }));
    expect(merged.aliases).toEqual(['MTL', 'Kadee Micro-trains']);
    expect((await body(send('GET', '/manufacturer'))).items).toHaveLength(1);
    expect(await body(send('GET', `/manufacturer/${mtl.id}/usage`))).toEqual({ total: 0, byTable: {} });

    expect((await send('DELETE', `/manufacturer/${mtl.id}`)).status).toBe(204);
    expect((await body(send('GET', '/manufacturer'))).items).toHaveLength(0);
    expect((await body(send('POST', `/manufacturer/${mtl.id}/restore`))).deletedAt).toBeNull();
  });

  it('turns bad input into clear errors', async () => {
    const { send } = await withOwner();
    const bad = await send('POST', '/car_type', { name: 'Boxcar', attributes: { aar_code: 'boxcar' } });
    expect(bad.status).toBe(400);
    expect(await body(bad)).toMatchObject({ error: 'validation_failed' });
    expect((await send('GET', '/spaceships')).status).toBe(404);
    expect((await send('GET', '/manufacturer/does-not-exist')).status).toBe(404);
    const merge = await send('POST', '/manufacturer/x/merge', {});
    expect(merge.status).toBe(400);
    const a = await body(send('POST', '/manufacturer', { name: 'Atlas' }));
    const self = await send('POST', `/manufacturer/${a.id}/merge`, { intoId: a.id });
    expect(self.status).toBe(422);
  });

  it('lets viewers read but not write, and hides other collections', async () => {
    const { db, send, collectionId } = await withOwner();
    await send('POST', '/manufacturer', { name: 'Atlas' });

    const viewer = db.insert(schema.users).values({ displayName: 'Viewer' }).returning().get();
    db.insert(schema.memberships).values({ collectionId, userId: viewer.id, role: 'viewer' }).run();
    const viewerCookie = `railtally_session=${createSession(db, { userId: viewer.id, method: 'local', userAgent: null, days: 1 })}`;
    expect((await send('GET', '/manufacturer', undefined, { cookie: viewerCookie })).status).toBe(200);
    const denied = await send('POST', '/manufacturer', { name: 'Kato' }, { cookie: viewerCookie });
    expect(denied.status).toBe(403);

    const stranger = db.insert(schema.users).values({ displayName: 'Stranger' }).returning().get();
    const strangerCookie = `railtally_session=${createSession(db, { userId: stranger.id, method: 'local', userAgent: null, days: 1 })}`;
    expect((await send('GET', '/manufacturer', undefined, { cookie: strangerCookie })).status).toBe(404);
    expect((await send('GET', '/manufacturer', undefined, {})).status).toBe(401);
  });

  it('holds API tokens to their scope and collection', async () => {
    const { app, cookie, send, db, userId } = await withOwner();
    const token = async (scope: string) =>
      (await body(app.request('/api/tokens', json({ name: scope, scope }, { cookie })))).token as string;
    const readToken = await token('read');
    const writeToken = await token('write');
    const auth = (t: string) => ({ authorization: `Bearer ${t}` });

    expect((await send('GET', '/manufacturer', undefined, auth(readToken))).status).toBe(200);
    const blocked = await send('POST', '/manufacturer', { name: 'Kato' }, auth(readToken));
    expect(blocked.status).toBe(403);
    expect(await body(blocked)).toMatchObject({ error: 'insufficient_scope', required: 'write' });
    expect((await send('POST', '/manufacturer', { name: 'Kato' }, auth(writeToken))).status).toBe(201);

    // A second collection the same user belongs to: the token can't reach it.
    const club = db.insert(schema.collections).values({ name: 'Club', baseCurrency: 'USD' }).returning().get();
    db.insert(schema.memberships).values({ collectionId: club.id, userId, role: 'owner' }).run();
    const res = await app.request(`/api/collections/${club.id}/reference/manufacturer`, { headers: auth(writeToken) });
    expect(res.status).toBe(404);

    // Changes made with a token are attributed to it in the audit log.
    const audit = db
      .select()
      .from(schema.auditLog)
      .all()
      .filter((a) => a.targetType === 'manufacturers');
    expect(audit.at(-1)).toMatchObject({ actorKind: 'token', actorUserId: userId });
  });
});
