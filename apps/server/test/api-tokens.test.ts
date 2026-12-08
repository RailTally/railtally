import { schema } from '@railtally/db';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_AUTH } from '../src/app.ts';
import { createSession } from '../src/auth/accounts.ts';
import { activeTokenCount, createApiToken, scopesForLevel } from '../src/auth/api-tokens.ts';
import { type AuthEnv, createAuth } from '../src/auth/routes.ts';
import { silentLogger } from '../src/logger.ts';
import { body, cookieHeader, cookiesFrom, json, migratedDb, runCleanups, SETUP_TOKEN, testApp } from './helpers.ts';

afterEach(runCleanups);

/** A fresh app with an admin set up; returns their browser cookie. */
async function withAdmin() {
  const t = testApp();
  const res = await t.app.request(
    '/api/setup',
    json({
      setupToken: SETUP_TOKEN,
      method: 'local',
      username: 'ada',
      password: 'a long enough password',
      collectionName: 'My N Scale',
      baseCurrency: 'USD',
    }),
  );
  const created = await body(res);
  return { ...t, cookie: cookieHeader(cookiesFrom(res)), userId: created.user.id, collectionId: created.collection.id };
}

/** What a browser on the RailTally page sends with every non-GET request. */
const BROWSER_ORIGIN = 'http://localhost:8080';
const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });

async function makeToken(app: Awaited<ReturnType<typeof withAdmin>>['app'], cookie: string, extra = {}) {
  const res = await app.request('/api/tokens', json({ name: 'Claude Desktop', scope: 'read', ...extra }, { cookie }));
  return { res, data: await body(res) };
}

describe('scope levels', () => {
  it('expand so each level includes the ones below it', () => {
    expect(scopesForLevel('read')).toEqual(['read']);
    expect(scopesForLevel('write:draft')).toEqual(['read', 'write:draft']);
    expect(scopesForLevel('write')).toEqual(['read', 'write:draft', 'write']);
  });
});

describe('creating and using a token', () => {
  it('is shown once, stored only as a hash, and works as a Bearer token', async () => {
    const { app, db, cookie, collectionId } = await withAdmin();
    const { res, data } = await makeToken(app, cookie);
    expect(res.status).toBe(201);
    expect(data.token).toMatch(/^rt_[A-Za-z0-9_-]{43}$/);
    expect(data).toMatchObject({
      name: 'Claude Desktop',
      scopes: ['read'],
      collectionId,
      collectionName: 'My N Scale',
    });
    expect(data.prefix).toBe(data.token.slice(0, 11));

    const stored = db.select().from(schema.apiTokens).get();
    expect(stored?.tokenHash).not.toContain(data.token);
    expect(JSON.stringify(stored)).not.toContain(data.token);

    const me = await app.request('/api/me', bearer(data.token));
    expect(me.status).toBe(200);
    expect((await body(me)).user.displayName).toBe('ada');

    // Listing never includes the token itself.
    const list = await body(app.request('/api/tokens', { headers: { cookie } }));
    expect(list.tokens).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(data.token);
  });

  it('records when it was last used', async () => {
    const { app, db, cookie } = await withAdmin();
    const { data } = await makeToken(app, cookie);
    expect(db.select().from(schema.apiTokens).get()?.lastUsedAt).toBeNull();
    await app.request('/api/me', bearer(data.token));
    expect(db.select().from(schema.apiTokens).get()?.lastUsedAt).toBeTypeOf('number');
  });

  it('writes create and revoke to the audit log', async () => {
    const { app, db, cookie } = await withAdmin();
    const { data } = await makeToken(app, cookie);
    await app.request(`/api/tokens/${data.id}`, { method: 'DELETE', headers: { cookie, origin: BROWSER_ORIGIN } });
    const audit = db.select().from(schema.auditLog).all();
    expect(audit.map((a) => [a.action, a.targetType, a.targetId])).toEqual([
      ['create', 'api_token', data.id],
      ['delete', 'api_token', data.id],
    ]);
    expect(JSON.stringify(audit)).not.toContain(data.token);
  });

  it('can expire', async () => {
    const { app, db, cookie } = await withAdmin();
    const { data } = await makeToken(app, cookie, { expiresInDays: 30 });
    expect(data.expiresAt).toBeGreaterThan(Date.now() + 29 * 24 * 60 * 60 * 1000);
    db.update(schema.apiTokens)
      .set({ expiresAt: Date.now() - 1 })
      .run();
    expect((await app.request('/api/me', bearer(data.token))).status).toBe(401);
  });
});

describe('rejecting tokens', () => {
  it('answers a bad token with 401 + WWW-Authenticate, even alongside a valid cookie', async () => {
    const { app, cookie } = await withAdmin();
    for (const token of ['rt_nope', 'not-even-our-format', `rt_${'x'.repeat(43)}`]) {
      const res = await app.request('/api/me', { headers: { authorization: `Bearer ${token}`, cookie } });
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe('Bearer error="invalid_token"');
    }
  });

  it('stops working once revoked, and only the owner can revoke it', async () => {
    const { app, db, cookie } = await withAdmin();
    const { data } = await makeToken(app, cookie);

    // Another user can't revoke it (looks like it doesn't exist).
    const other = db.insert(schema.users).values({ displayName: 'Bob' }).returning().get();
    const otherCookie = `railtally_session=${createSession(db, { userId: other.id, method: 'local', userAgent: null, days: 1 })}`;
    const theirs = await app.request(`/api/tokens/${data.id}`, {
      method: 'DELETE',
      headers: { cookie: otherCookie, origin: BROWSER_ORIGIN },
    });
    expect(theirs.status).toBe(404);

    const mine = await app.request(`/api/tokens/${data.id}`, {
      method: 'DELETE',
      headers: { cookie, origin: BROWSER_ORIGIN },
    });
    expect(mine.status).toBe(204);
    expect((await app.request('/api/me', bearer(data.token))).status).toBe(401);
    expect(
      (await app.request(`/api/tokens/${data.id}`, { method: 'DELETE', headers: { cookie, origin: BROWSER_ORIGIN } }))
        .status,
    ).toBe(404);
  });

  it('stops working when the owner is disabled or removed from the collection', async () => {
    const { app, db, cookie, userId } = await withAdmin();
    const { data } = await makeToken(app, cookie);

    db.update(schema.users).set({ disabledAt: Date.now() }).where(eq(schema.users.id, userId)).run();
    expect((await app.request('/api/me', bearer(data.token))).status).toBe(401);

    db.update(schema.users).set({ disabledAt: null }).where(eq(schema.users.id, userId)).run();
    expect((await app.request('/api/me', bearer(data.token))).status).toBe(200);

    db.delete(schema.memberships).where(eq(schema.memberships.userId, userId)).run();
    expect((await app.request('/api/me', bearer(data.token))).status).toBe(401);
  });

  it('cannot manage tokens, so a leaked token cannot mint a stronger one', async () => {
    const { app, cookie } = await withAdmin();
    const { data } = await makeToken(app, cookie, { scope: 'write' });
    const res = await app.request(
      '/api/tokens',
      json({ name: 'escalate', scope: 'write' }, bearer(data.token).headers),
    );
    expect(res.status).toBe(403);
    expect(await body(res)).toEqual({ error: 'session_required' });
    expect((await app.request('/api/tokens', bearer(data.token))).status).toBe(403);
  });
});

describe('cross-site request protection', () => {
  it('still guards cookie requests, but does not get in the way of token clients', async () => {
    const { app, cookie } = await withAdmin();
    const { data } = await makeToken(app, cookie, { scope: 'write' });

    // A cookie-carrying DELETE with no Origin (what a forged cross-site request looks like) is refused.
    const forged = await app.request(`/api/tokens/${data.id}`, { method: 'DELETE', headers: { cookie } });
    expect(forged.status).toBe(403);
    expect(await forged.text()).toBe('Forbidden');

    // A token client (curl, MCP) sends no Origin; it reaches the real permission check instead.
    const scripted = await app.request(`/api/tokens/${data.id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${data.token}` },
    });
    expect(await body(scripted)).toEqual({ error: 'session_required' });
  });
});

describe('what a token may reach', () => {
  it('sees only its own collection', async () => {
    const { app, db, cookie, userId } = await withAdmin();
    const club = db.insert(schema.collections).values({ name: 'Club Layout', baseCurrency: 'USD' }).returning().get();
    db.insert(schema.memberships).values({ collectionId: club.id, userId, role: 'editor' }).run();

    const browser = await body(app.request('/api/collections', { headers: { cookie } }));
    expect(browser.collections.map((c: { name: string }) => c.name).sort()).toEqual(['Club Layout', 'My N Scale']);

    // With two collections, the token must say which one.
    expect((await makeToken(app, cookie)).res.status).toBe(400);
    const { data } = await makeToken(app, cookie, { collectionId: club.id });
    const viaToken = await body(app.request('/api/collections', bearer(data.token)));
    expect(viaToken.collections).toEqual([{ id: club.id, name: 'Club Layout', role: 'editor' }]);
  });

  it('never exceeds the owner role: viewers get read-only tokens', async () => {
    const { app, db, cookie, userId, collectionId } = await withAdmin();
    const viewer = db.insert(schema.users).values({ displayName: 'Viewer' }).returning().get();
    db.insert(schema.memberships).values({ collectionId, userId: viewer.id, role: 'viewer' }).run();
    const viewerCookie = `railtally_session=${createSession(db, { userId: viewer.id, method: 'local', userAgent: null, days: 1 })}`;

    const denied = await app.request('/api/tokens', json({ name: 'x', scope: 'write' }, { cookie: viewerCookie }));
    expect(denied.status).toBe(403);
    expect(await body(denied)).toMatchObject({ error: 'scope_exceeds_role', role: 'viewer' });
    expect((await makeToken(app, viewerCookie)).res.status).toBe(201);

    // An owner's write token is cut down to read if they are later demoted.
    const { data } = await makeToken(app, cookie, { scope: 'write' });
    db.update(schema.memberships).set({ role: 'viewer' }).where(eq(schema.memberships.userId, userId)).run();
    const app2 = createAuth({
      config: DEFAULT_AUTH,
      getDb: () => db,
      remoteAddress: () => undefined,
      setup: { token: null, windowEndsAt: null },
      oidc: [],
      log: silentLogger,
    });
    const probe = new Hono<AuthEnv>();
    probe.use('*', app2.identify);
    probe.get('/scopes', (c) => c.json(c.get('apiToken')));
    expect((await body(probe.request('/scopes', bearer(data.token)))).scopes).toEqual(['read']);
  });

  it('is held to its scope by requireScope', async () => {
    const db = migratedDb();
    const auth = createAuth({
      config: DEFAULT_AUTH,
      getDb: () => db,
      remoteAddress: () => undefined,
      setup: { token: SETUP_TOKEN, windowEndsAt: null },
      oidc: [],
      log: silentLogger,
    });
    const app = new Hono<AuthEnv>();
    app.use('*', auth.identify);
    app.route('/', auth.routes);
    app.post('/api/things', auth.requireUser, auth.requireScope('write'), (c) => c.json({ ok: true }));
    app.post('/api/drafts', auth.requireUser, auth.requireScope('write:draft'), (c) => c.json({ ok: true }));

    const setupRes = await app.request(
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
    const cookie = cookieHeader(cookiesFrom(setupRes));
    const token = async (scope: string) =>
      (await body(app.request('/api/tokens', json({ name: scope, scope }, { cookie })))).token as string;

    const read = await token('read');
    const draft = await token('write:draft');
    const write = await token('write');

    const call = (path: string, t: string) =>
      app.request(path, { method: 'POST', headers: { authorization: `Bearer ${t}` } });
    expect((await call('/api/things', read)).status).toBe(403);
    expect(await body(call('/api/things', draft))).toEqual({ error: 'insufficient_scope', required: 'write' });
    expect((await call('/api/things', write)).status).toBe(200);
    expect((await call('/api/drafts', read)).status).toBe(403);
    expect((await call('/api/drafts', draft)).status).toBe(200);
    // A browser login isn't limited by token scopes.
    expect((await app.request('/api/things', { method: 'POST', headers: { cookie } })).status).toBe(200);
  });
});

describe('active token count', () => {
  it('leaves out revoked and expired tokens', () => {
    const db = migratedDb();
    const user = db.insert(schema.users).values({ displayName: 'Ann' }).returning().get();
    const col = db.insert(schema.collections).values({ name: 'Home', baseCurrency: 'USD' }).returning().get();
    const make = () =>
      createApiToken(db, { userId: user.id, collectionId: col.id, name: 't', level: 'read', expiresInDays: 30 });
    make();
    const old = make();
    db.update(schema.apiTokens)
      .set({ expiresAt: Date.now() - 1000 })
      .where(eq(schema.apiTokens.id, old.summary.id))
      .run();
    expect(activeTokenCount(db, user.id)).toBe(1);
  });
});

describe('personal preferences', () => {
  it('are read and saved from a browser login, never with a token', async () => {
    const { app, cookie } = await withAdmin();
    const first = await body(app.request('/api/me/preferences', { headers: { cookie } }));
    expect(first.preferences).toEqual({ 'items.column_order': {}, 'display.language': null });

    const saved = await app.request('/api/me/preferences', {
      method: 'PATCH',
      headers: { cookie, origin: BROWSER_ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ 'items.column_order': { owned: ['road', 'displayName'] } }),
    });
    expect(saved.status).toBe(200);
    expect((await body(saved)).preferences['items.column_order']).toEqual({ owned: ['road', 'displayName'] });

    const { data } = await makeToken(app, cookie, { scope: 'write' });
    expect((await app.request('/api/me/preferences', bearer(data.token))).status).toBe(403);
  });
});

describe('creating collections', () => {
  it('lets anyone signed in create one (browser only), with them as owner', async () => {
    const { app, cookie, collectionId } = await withAdmin();
    const created = await app.request('/api/collections', {
      method: 'POST',
      headers: { cookie, origin: BROWSER_ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'My HO', kind: 'personal', baseCurrency: 'USD', copyListsFrom: collectionId }),
    });
    expect(created.status).toBe(201);
    const { collection } = await body(created);
    expect(collection).toMatchObject({ name: 'My HO', role: 'owner' });
    const list = await body(app.request('/api/collections', { headers: { cookie } }));
    expect(list.collections.map((c: { name: string }) => c.name).sort()).toEqual(['My HO', 'My N Scale']);

    const { data } = await makeToken(app, cookie, { scope: 'write', collectionId });
    const viaToken = await app.request('/api/collections', {
      method: 'POST',
      headers: { authorization: `Bearer ${data.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Nope', baseCurrency: 'USD' }),
    });
    expect(viaToken.status).toBe(403);
  });

  it('cannot accept an invite to another collection (Codex review #19)', async () => {
    const { app, cookie, collectionId } = await withAdmin();
    const invite = await body(
      app.request(
        `/api/collections/${collectionId}/invites`,
        json({ role: 'editor' }, { cookie, origin: BROWSER_ORIGIN }),
      ),
    );
    const inviteToken = String(invite.link).split('/invite/')[1];
    const { data } = await makeToken(app, cookie, { scope: 'write' });
    const res = await app.request(`/api/invites/${inviteToken}/accept`, {
      method: 'POST',
      headers: { authorization: `Bearer ${data.token}`, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(403);
    expect((await body(res)).error).toBe('session_required');
  });

  it('still checks the origin when the Authorization header is not a token (Codex review #20)', async () => {
    const { app, cookie } = await withAdmin();
    // A proxy in front may add Basic auth; the cookie still signs the person in.
    const send = (headers: Record<string, string>) =>
      app.request('/api/tokens', {
        method: 'POST',
        headers: { cookie, authorization: 'Basic dXNlcjpwYXNz', 'content-type': 'text/plain', ...headers },
        body: 'x',
      });
    expect((await send({})).status).toBe(403);
    expect((await send({ origin: 'https://evil.example' })).status).toBe(403);
    expect((await send({ origin: BROWSER_ORIGIN })).status).not.toBe(403);
  });
});
