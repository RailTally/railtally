import { getInstallSetting, getSettings } from '@railtally/core';
import { schema } from '@railtally/db';
import { REGIONS } from '@railtally/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { ANONYMOUS_BODY_BYTES } from '../src/app.ts';
import { FailureLimiter } from '../src/auth/limiter.ts';
import type { OidcClaims, OidcFlow, OidcProvider } from '../src/auth/oidc.ts';
import { body, cookieHeader, cookiesFrom, json, runCleanups, SETUP_TOKEN, testApp } from './helpers.ts';

afterEach(runCleanups);

const SESSION = 'railtally_session';
const setupBody = (extra: Record<string, unknown> = {}) => ({
  setupToken: SETUP_TOKEN,
  method: 'local',
  username: 'Ada',
  password: 'a long enough password',
  collectionName: 'My N Scale',
  baseCurrency: 'USD',
  ...extra,
});

describe('first-run setup with a local password', () => {
  it('reports that setup is required, then creates the admin, collection and a session', async () => {
    const { app, db, setup } = testApp();

    const status = await body(app.request('/api/auth/status'));
    expect(status).toMatchObject({ setupRequired: true, modes: ['local'], user: null });

    const res = await app.request('/api/setup', json(setupBody()));
    expect(res.status).toBe(201);
    const created = await body(res);
    expect(created.user).toMatchObject({ displayName: 'ada', isInstanceAdmin: true });
    expect(created.collection).toMatchObject({ name: 'My N Scale' });
    expect(setup.token).toBeNull();

    const membership = db.select().from(schema.memberships).get();
    expect(membership?.role).toBe('owner');

    const cookies = cookiesFrom(res);
    expect(cookies[SESSION]).toBeDefined();
    const me = await app.request('/api/me', { headers: { cookie: cookieHeader(cookies) } });
    expect(me.status).toBe(200);
    expect((await body(me)).user.displayName).toBe('ada');

    // The stored session is a hash, never the cookie value.
    const stored = db.select().from(schema.sessions).get();
    expect(stored?.tokenHash).not.toBe(cookies[SESSION]);
    expect(stored?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('saves the regions picked at setup before the seed loads, and offers every region', async () => {
    let regionsAtSeed: unknown = null;
    const { app, db } = testApp(
      {},
      { onCollectionCreated: (d, id) => (regionsAtSeed = getSettings(d, id)['regions.mine']) },
    );
    const page = await (await app.request('/setup')).text();
    for (const r of REGIONS) expect(page).toContain(`value="${r.key}"`);

    const res = await app.request('/api/setup', json(setupBody({ regions: ['uk_ireland', 'japan'] })));
    expect(res.status).toBe(201);
    expect(regionsAtSeed).toEqual(['uk_ireland', 'japan']);
    const { collection } = await body(res);
    expect(getSettings(db, collection.id)['regions.mine']).toEqual(['uk_ireland', 'japan']);
  });

  it('turns the community catalog on only when ticked at setup, and sending only with lookups', async () => {
    const page = await (await testApp().app.request('/setup')).text();
    expect(page).toContain('name="catalogLookup"');
    expect(page).toContain('name="catalogSubmit"');

    const both = testApp();
    expect(
      (await both.app.request('/api/setup', json(setupBody({ catalogLookup: true, catalogSubmit: true })))).status,
    ).toBe(201);
    expect(getInstallSetting(both.db, 'catalog.lookup')).toBe(true);
    expect(getInstallSetting(both.db, 'catalog.submit')).toBe(true);
    // Opting in never makes a submit key: that waits for the first send.
    expect(getInstallSetting(both.db, 'catalog.submitter')).toBeNull();

    const lookupOnly = testApp();
    await lookupOnly.app.request('/api/setup', json(setupBody({ catalogLookup: true })));
    expect(getInstallSetting(lookupOnly.db, 'catalog.lookup')).toBe(true);
    expect(getInstallSetting(lookupOnly.db, 'catalog.submit')).toBe(false);

    const sendWithoutLookup = testApp();
    await sendWithoutLookup.app.request('/api/setup', json(setupBody({ catalogLookup: false, catalogSubmit: true })));
    expect(getInstallSetting(sendWithoutLookup.db, 'catalog.lookup')).toBe(false);
    expect(getInstallSetting(sendWithoutLookup.db, 'catalog.submit')).toBe(false);

    const none = testApp();
    await none.app.request('/api/setup', json(setupBody()));
    expect(getInstallSetting(none.db, 'catalog.lookup')).toBe(false);
    expect(getInstallSetting(none.db, 'catalog.submit')).toBe(false);

    expect((await testApp().app.request('/api/setup', json(setupBody({ catalogLookup: 'yes' })))).status).toBe(400);
  });

  it('turns Wikidata lookups and the release check on only when ticked at setup', async () => {
    const page = await (await testApp().app.request('/setup')).text();
    expect(page).toContain('<input type="checkbox" name="wikidataLookup" value="1">');
    expect(page).toContain('<input type="checkbox" name="updateCheck" value="1">');

    const forced: unknown[] = [];
    const updates = {
      tick: async (options?: { force?: boolean }) => {
        forced.push(options);
      },
      status: () => ({ enabled: false, current: '0.0.0-test', latest: null, checkedAt: null, checking: false }),
    };
    const both = testApp({}, { updates });
    expect(
      (await both.app.request('/api/setup', json(setupBody({ wikidataLookup: true, updateCheck: true })))).status,
    ).toBe(201);
    expect(getInstallSetting(both.db, 'lookup.online')).toBe(true);
    expect(getInstallSetting(both.db, 'update.check')).toBe(true);
    // Asks GitHub right away rather than within the hour.
    expect(forced).toEqual([{ force: true }]);
    // The catalog stays off: each switch is its own choice.
    expect(getInstallSetting(both.db, 'catalog.lookup')).toBe(false);

    const wikidataOnly = testApp({}, { updates });
    await wikidataOnly.app.request('/api/setup', json(setupBody({ wikidataLookup: true })));
    expect(getInstallSetting(wikidataOnly.db, 'lookup.online')).toBe(true);
    expect(getInstallSetting(wikidataOnly.db, 'update.check')).toBe(false);
    expect(forced).toHaveLength(1);

    const none = testApp();
    await none.app.request('/api/setup', json(setupBody()));
    expect(getInstallSetting(none.db, 'lookup.online')).toBe(false);
    expect(getInstallSetting(none.db, 'update.check')).toBe(false);

    expect((await testApp().app.request('/api/setup', json(setupBody({ updateCheck: 'yes' })))).status).toBe(400);
    expect((await testApp().app.request('/api/setup', json(setupBody({ wikidataLookup: 1 })))).status).toBe(400);
  });

  it('saves the catalog choices with the account: if one fails, setup can be tried again', async () => {
    const { app, db } = testApp();
    // Fail the second catalog write only (Codex adversarial review of 1e7c1ae).
    db.$client.exec(`create temp trigger fail_submit before insert on settings when new.key = 'catalog.submit'
      begin select raise(abort, 'disk trouble'); end`);
    const failed = await app.request('/api/setup', json(setupBody({ catalogLookup: true, catalogSubmit: true })));
    expect(failed.status).toBe(500);
    expect(db.select().from(schema.users).all()).toEqual([]);
    expect(getInstallSetting(db, 'catalog.lookup')).toBe(false);

    db.$client.exec('drop trigger fail_submit');
    const res = await app.request('/api/setup', json(setupBody({ catalogLookup: true, catalogSubmit: true })));
    expect(res.status).toBe(201);
    expect(getInstallSetting(db, 'catalog.submit')).toBe(true);
  });

  it('saves metric units picked at setup (imperial when not given)', async () => {
    const metric = testApp();
    const res = await metric.app.request('/api/setup', json(setupBody({ baseCurrency: 'EUR', units: 'metric' })));
    expect(res.status).toBe(201);
    const { collection } = await body(res);
    const row = metric.db.select().from(schema.collections).where(eq(schema.collections.id, collection.id)).get();
    expect(row).toMatchObject({ baseCurrency: 'EUR', units: 'metric' });

    const plain = testApp();
    const made = await body(await plain.app.request('/api/setup', json(setupBody())));
    const dflt = plain.db.select().from(schema.collections).where(eq(schema.collections.id, made.collection.id)).get();
    expect(dflt?.units).toBe('imperial');
    expect((await plain.app.request('/setup')).status).toBe(200);
  });

  it('refuses an unknown region at setup', async () => {
    const { app } = testApp();
    expect((await app.request('/api/setup', json(setupBody({ regions: ['atlantis'] })))).status).toBe(400);
  });

  it('needs the setup token and a decent password, and only works once', async () => {
    const { app } = testApp();
    expect((await app.request('/api/setup', json(setupBody({ setupToken: 'guess' })))).status).toBe(403);
    const weak = await app.request('/api/setup', json(setupBody({ password: 'short' })));
    expect(weak.status).toBe(400);
    expect(await weak.json()).toMatchObject({ error: 'weak_password' });
    expect((await app.request('/api/setup', json(setupBody({ baseCurrency: 'dollars' })))).status).toBe(400);

    expect((await app.request('/api/setup', json(setupBody()))).status).toBe(201);
    expect((await app.request('/api/setup', json(setupBody()))).status).toBe(409);
  });

  it('refuses a method that is not enabled', async () => {
    const { app } = testApp();
    const res = await app.request('/api/setup', json(setupBody({ method: 'oidc' })));
    expect(await res.json()).toEqual({ error: 'method_not_enabled' });
  });
});

describe('local login', () => {
  async function appWithAdmin(limiter?: FailureLimiter) {
    const t = testApp({}, limiter ? { limiter } : {});
    await t.app.request('/api/setup', json(setupBody()));
    return t;
  }

  it('logs in case-insensitively and logs out', async () => {
    const { app } = await appWithAdmin();
    const res = await app.request('/api/auth/login', json({ username: 'ADA', password: 'a long enough password' }));
    expect(res.status).toBe(200);
    const cookies = cookiesFrom(res);

    const me = await app.request('/api/me', { headers: { cookie: cookieHeader(cookies) } });
    expect(me.status).toBe(200);

    const out = await app.request('/api/auth/logout', {
      method: 'POST',
      headers: { cookie: cookieHeader(cookies), origin: 'http://localhost:8080' },
    });
    expect(out.status).toBe(204);
    const after = await app.request('/api/me', { headers: { cookie: cookieHeader(cookies) } });
    expect(after.status).toBe(401);
  });

  it("behind a trusted proxy, one visitor's failures do not lock out another", async () => {
    const t = testApp({ trustedProxies: ['10.0.0.5'] }, { limiter: new FailureLimiter(3) });
    await t.app.request('/api/setup', json(setupBody()));
    const via = (client: string, password: string, username = 'ada') =>
      t.app.request(
        '/api/auth/login',
        json({ username, password }, { 'x-test-peer': '10.0.0.5', 'x-forwarded-for': client }),
      );
    for (let i = 0; i < 3; i++) await via('198.51.100.66', `wrong ${i} password`, `nobody${i}`);
    expect((await via('198.51.100.66', 'x', 'someone')).status).toBe(429);
    expect((await via('198.51.100.7', 'a long enough password')).status).toBe(200);
  });

  it('refuses a huge body from someone not signed in before reading it (L2 review A5)', async () => {
    const { app } = await appWithAdmin();
    const huge = await app.request(
      '/api/auth/login',
      json({ username: 'ada', password: 'x'.repeat(ANONYMOUS_BODY_BYTES + 1) }),
    );
    expect(huge.status).toBe(413);
    // An ordinary sign-in still works.
    const ok = await app.request('/api/auth/login', json({ username: 'ada', password: 'a long enough password' }));
    expect(ok.status).toBe(200);
  });

  it('gives the same answer for a wrong password and an unknown user', async () => {
    const { app } = await appWithAdmin();
    const wrong = await app.request('/api/auth/login', json({ username: 'ada', password: 'nope nope nope' }));
    const unknown = await app.request('/api/auth/login', json({ username: 'nobody', password: 'nope nope nope' }));
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(await wrong.json()).toEqual(await unknown.json());
  });

  it('counts guesses sent together, so they cannot all slip past the limit (adversarial review 2026-12-09 #13)', async () => {
    const limiter = new FailureLimiter(3);
    const { app } = await appWithAdmin(limiter);
    const answers = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        app.request('/api/auth/login', json({ username: 'ada', password: `wrong ${i} password` })),
      ),
    );
    const statuses = answers.map((r) => r.status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(3);
    expect(statuses.filter((s) => s === 429)).toHaveLength(9);
  });

  it('locks out after repeated failures, even with the right password', async () => {
    const { app } = await appWithAdmin(new FailureLimiter(3));
    for (let i = 0; i < 3; i++) {
      await app.request('/api/auth/login', json({ username: 'ada', password: `wrong ${i} password` }));
    }
    const res = await app.request('/api/auth/login', json({ username: 'ada', password: 'a long enough password' }));
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('900');
  });

  it("counts failures per address only: guessing elsewhere doesn't lock the account (L2 review A8)", async () => {
    const { app } = await appWithAdmin(new FailureLimiter(3));
    const from = (peer: string, password: string) =>
      app.request('/api/auth/login', json({ username: 'ada', password }, { 'x-test-peer': peer }));
    for (let i = 0; i < 5; i++) await from('203.0.113.9', `bot guess ${i}`);
    expect((await from('203.0.113.9', 'a long enough password')).status).toBe(429);
    // The real person, somewhere else, still gets in.
    expect((await from('198.51.100.20', 'a long enough password')).status).toBe(200);
  });

  it('rejects expired sessions and disabled users', async () => {
    const { app, db } = await appWithAdmin();
    const login = await app.request('/api/auth/login', json({ username: 'ada', password: 'a long enough password' }));
    const cookie = cookieHeader(cookiesFrom(login));

    db.update(schema.sessions)
      .set({ expiresAt: Date.now() - 1 })
      .run();
    expect((await app.request('/api/me', { headers: { cookie } })).status).toBe(401);
    expect(db.select().from(schema.sessions).all()).toHaveLength(1); // only the setup session remains

    const again = await app.request('/api/auth/login', json({ username: 'ada', password: 'a long enough password' }));
    db.update(schema.users).set({ disabledAt: Date.now() }).run();
    const res = await app.request('/api/me', { headers: { cookie: cookieHeader(cookiesFrom(again)) } });
    expect(res.status).toBe(401);
  });

  it('is unavailable when local login is turned off', async () => {
    const { app } = testApp({ modes: ['oidc'] });
    expect((await app.request('/api/auth/login', json({ username: 'a', password: 'b' }))).status).toBe(404);
  });
});

describe('API protection', () => {
  it('keeps /api private but leaves health, version and login status public', async () => {
    const { app } = testApp();
    expect((await app.request('/api/collections')).status).toBe(401);
    expect((await app.request('/api/me')).status).toBe(401);
    expect((await app.request('/api/version')).status).toBe(200);
    expect((await app.request('/api/auth/status')).status).toBe(200);
    expect((await app.request('/healthz')).status).toBe(200);
  });

  it('blocks cross-site HTML form posts', async () => {
    const { app } = testApp();
    const res = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.example' },
      body: 'username=ada&password=x',
    });
    expect(res.status).toBe(403);
  });
});

describe('trusted-header login (Authelia forward-auth)', () => {
  const PROXY = '198.51.100.10';
  const headerApp = () =>
    testApp({
      modes: ['trusted_header'],
      trustedHeader: {
        proxies: [PROXY],
        userHeader: 'Remote-User',
        nameHeader: 'Remote-Name',
        emailHeader: 'Remote-Email',
      },
    });
  const fromProxy = (user: string) => ({ 'x-test-peer': PROXY, 'remote-user': user, 'remote-name': 'Ada L' });

  it('sets up and logs in from the proxy without any cookie', async () => {
    const { app } = headerApp();
    const status = await body(app.request('/api/auth/status', { headers: fromProxy('ada') }));
    expect(status.pendingIdentity).toEqual({ provider: 'trusted_header', displayName: 'Ada L', email: null });

    const res = await app.request(
      '/api/setup',
      json(
        { setupToken: SETUP_TOKEN, method: 'trusted_header', collectionName: 'Trains', baseCurrency: 'USD' },
        fromProxy('ada'),
      ),
    );
    expect(res.status).toBe(201);
    expect(cookiesFrom(res)).toEqual({});

    const me = await app.request('/api/me', { headers: fromProxy('ada') });
    expect((await body(me)).user.displayName).toBe('Ada L');
  });

  it('ignores the header from anyone but the proxy', async () => {
    const { app } = headerApp();
    await app.request(
      '/api/setup',
      json(
        { setupToken: SETUP_TOKEN, method: 'trusted_header', collectionName: 'Trains', baseCurrency: 'USD' },
        fromProxy('ada'),
      ),
    );
    const spoofed = await app.request('/api/me', { headers: { 'x-test-peer': '198.51.100.50', 'remote-user': 'ada' } });
    expect(spoofed.status).toBe(401);
  });

  it('lets someone signed in by the proxy create an API token and an invite (Codex review of 0f859a7)', async () => {
    const { app } = headerApp();
    const setup = await body(
      app.request(
        '/api/setup',
        json(
          { setupToken: SETUP_TOKEN, method: 'trusted_header', collectionName: 'Trains', baseCurrency: 'USD' },
          fromProxy('ada'),
        ),
      ),
    );
    const post = (path: string, payload: unknown) =>
      app.request(path, json(payload, { ...fromProxy('ada'), origin: 'http://localhost:8080' }));
    expect((await post('/api/tokens', { name: 'mcp', scope: 'read' })).status).toBe(201);
    expect((await post(`/api/collections/${setup.collection.id}/invites`, { role: 'viewer' })).status).toBe(201);
  });

  it('refuses people the proxy knows but RailTally does not', async () => {
    const { app } = headerApp();
    await app.request(
      '/api/setup',
      json(
        { setupToken: SETUP_TOKEN, method: 'trusted_header', collectionName: 'Trains', baseCurrency: 'USD' },
        fromProxy('ada'),
      ),
    );
    const res = await app.request('/api/me', { headers: fromProxy('mallory') });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'not_invited' });
  });
});

describe('OIDC login (with a stand-in provider)', () => {
  const ISSUER = 'https://auth.example.com';

  function fakeProvider(claimsFor: (code: string) => OidcClaims): OidcProvider {
    return {
      id: 'default',
      issuer: ISSUER,
      displayName: 'Example SSO',
      async begin(returnTo) {
        const flow: OidcFlow = { state: 'st', nonce: 'no', codeVerifier: 'cv', returnTo };
        return { redirectTo: `${ISSUER}/authorize?state=st`, flow };
      },
      async complete(callbackUrl, flow) {
        if (callbackUrl.searchParams.get('state') !== flow.state) throw new Error('state mismatch');
        return claimsFor(callbackUrl.searchParams.get('code') ?? '');
      },
    };
  }

  const claims = (subject: string): OidcClaims => ({
    issuer: ISSUER,
    subject,
    email: `${subject}@example.com`,
    name: subject,
  });

  async function loginRoundTrip(app: ReturnType<typeof testApp>['app'], code: string, returnTo = '/') {
    const start = await app.request(`/auth/oidc/login?returnTo=${encodeURIComponent(returnTo)}`);
    expect(start.status).toBe(302);
    expect(start.headers.get('location')).toBe(`${ISSUER}/authorize?state=st`);
    const flowCookie = cookieHeader(cookiesFrom(start));
    return app.request(`/auth/oidc/callback?code=${code}&state=st`, { headers: { cookie: flowCookie } });
  }

  it('walks a brand-new install through setup, then logs back in', async () => {
    const { app } = testApp({ modes: ['oidc'] }, { oidc: [fakeProvider(claims)] });

    const back = await loginRoundTrip(app, 'ada');
    expect(back.status).toBe(302);
    expect(back.headers.get('location')).toBe('/setup');
    const pending = cookieHeader(cookiesFrom(back));

    const status = await body(app.request('/api/auth/status', { headers: { cookie: pending } }));
    expect(status.pendingIdentity).toEqual({ provider: 'oidc', displayName: 'ada', email: 'ada@example.com' });
    expect(status.oidc).toEqual([{ id: 'default', name: 'Example SSO', loginUrl: '/auth/oidc/login' }]);

    const setupRes = await app.request(
      '/api/setup',
      json(
        { setupToken: SETUP_TOKEN, method: 'oidc', collectionName: 'Trains', baseCurrency: 'USD' },
        { cookie: pending },
      ),
    );
    expect(setupRes.status).toBe(201);
    expect((await body(setupRes)).user).toMatchObject({ displayName: 'ada', email: 'ada@example.com' });

    const again = await loginRoundTrip(app, 'ada', '/items?status=owned');
    expect(again.status).toBe(302);
    expect(again.headers.get('location')).toBe('/items?status=owned');
    const me = await app.request('/api/me', { headers: { cookie: cookieHeader(cookiesFrom(again)) } });
    expect((await body(me)).user.displayName).toBe('ada');
  });

  it('refuses unknown people after setup and never redirects off-site', async () => {
    const { app } = testApp({ modes: ['oidc'] }, { oidc: [fakeProvider(claims)] });
    const first = await loginRoundTrip(app, 'ada');
    await app.request(
      '/api/setup',
      json(
        { setupToken: SETUP_TOKEN, method: 'oidc', collectionName: 'Trains', baseCurrency: 'USD' },
        { cookie: cookieHeader(cookiesFrom(first)) },
      ),
    );

    const stranger = await loginRoundTrip(app, 'mallory');
    expect(stranger.status).toBe(403);

    const sneaky = await loginRoundTrip(app, 'ada', 'https://evil.example/phish');
    expect(sneaky.headers.get('location')).toBe('/');
  });

  it('lets someone with no account sign in from an invite link and join', async () => {
    const { app } = testApp({ modes: ['oidc'] }, { oidc: [fakeProvider(claims)] });
    const first = await loginRoundTrip(app, 'ada');
    const setup = await app.request(
      '/api/setup',
      json(
        { setupToken: SETUP_TOKEN, method: 'oidc', collectionName: 'Club', baseCurrency: 'USD' },
        { cookie: cookieHeader(cookiesFrom(first)) },
      ),
    );
    const adaCookie = cookieHeader(cookiesFrom(setup));
    const collectionId = (await body(setup)).collection.id;
    const invite = await body(
      app.request(
        `/api/collections/${collectionId}/invites`,
        json({ role: 'editor' }, { cookie: adaCookie, origin: 'http://localhost:8080' }),
      ),
    );
    const path = `/invite/${String(invite.link).split('/invite/')[1]}`;

    // Grace has no account: back from her provider, she lands on the invite page, not a 403.
    const back = await loginRoundTrip(app, 'grace', path);
    expect(back.status).toBe(302);
    expect(back.headers.get('location')).toBe(path);
    const pending = cookieHeader(cookiesFrom(back));
    const info = await body(
      app.request(`/api${path.replace('/invite/', '/invites/')}`, { headers: { cookie: pending } }),
    );
    expect(info.pendingIdentity).toEqual({ provider: 'oidc', displayName: 'grace', email: 'grace@example.com' });

    const joined = await app.request(
      `/api${path.replace('/invite/', '/invites/')}/accept`,
      json({}, { cookie: pending, origin: 'http://localhost:8080' }),
    );
    expect(joined.status).toBe(200);
    const me = await body(app.request('/api/me', { headers: { cookie: cookieHeader(cookiesFrom(joined)) } }));
    expect(me.user).toMatchObject({ displayName: 'grace', email: 'grace@example.com' });

    // Without an invite, strangers are still refused.
    expect((await loginRoundTrip(app, 'mallory')).status).toBe(403);
  });

  it('rejects a callback with no login in progress', async () => {
    const { app } = testApp({ modes: ['oidc'] }, { oidc: [fakeProvider(claims)] });
    const res = await app.request('/auth/oidc/callback?code=x&state=st');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'login_expired' });
  });

  it('reports a failed exchange without logging anyone in', async () => {
    const failing: OidcProvider = {
      ...fakeProvider(claims),
      complete: async () => {
        throw new Error('invalid_grant');
      },
    };
    const { app, db } = testApp({ modes: ['oidc'] }, { oidc: [failing] });
    const res = await loginRoundTrip(app, 'ada');
    expect(res.status).toBe(401);
    expect(db.select().from(schema.sessions).where(eq(schema.sessions.method, 'oidc')).all()).toHaveLength(0);
  });
});

describe('first-run setup window', () => {
  const noToken = (extra: Record<string, unknown> = {}) => {
    const { setupToken: _drop, ...rest } = setupBody(extra);
    return rest;
  };

  it('needs no token while the window is open', async () => {
    const { app, setup } = testApp();
    setup.windowEndsAt = Date.now() + 60_000;
    const status = await body(app.request('/api/auth/status'));
    expect(status.setup).toMatchObject({ windowOpen: true });
    const res = await app.request('/api/setup', json(noToken()));
    expect(res.status).toBe(201);
    expect(setup.windowEndsAt).toBeNull();
    expect(setup.token).toBeNull();
  });

  it('falls back to the token once the window has closed', async () => {
    const { app, setup } = testApp();
    setup.windowMinutes = 30;
    setup.windowEndsAt = Date.now() - 1;
    expect((await body(app.request('/api/auth/status'))).setup).toMatchObject({ windowOpen: false });
    const missing = await app.request('/api/setup', json(noToken()));
    expect(await body(missing)).toEqual({ error: 'setup_window_closed' });
    // With no window configured, "closed" would send people restarting in circles.
    setup.windowMinutes = 0;
    expect(await body(app.request('/api/setup', json(noToken())))).toEqual({ error: 'setup_token_required' });
    expect((await app.request('/api/setup', json(setupBody({ setupToken: 'guess' })))).status).toBe(403);
    expect((await app.request('/api/setup', json(setupBody()))).status).toBe(201);
  });

  it('sends the home page to setup until an administrator exists', async () => {
    const { app } = testApp();
    const before = await app.request('/');
    expect(before.status).toBe(302);
    expect(before.headers.get('location')).toBe('/setup');
    await app.request('/api/setup', json(setupBody()));
    expect((await app.request('/')).status).toBe(200);
    expect((await body(app.request('/api/auth/status'))).setup).toBeNull();
  });
});
