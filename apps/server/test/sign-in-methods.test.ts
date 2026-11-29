// Several single sign-on providers, and linking sign-in methods to one account (2026-11-29).

import { afterEach, describe, expect, it } from 'vitest';
import type { OidcClaims, OidcFlow, OidcProvider } from '../src/auth/oidc.ts';
import { ConfigError, loadConfig } from '../src/config.ts';
import { body, cookieHeader, cookiesFrom, json, runCleanups, SETUP_TOKEN, testApp } from './helpers.ts';

afterEach(runCleanups);

const ORIGIN = 'http://localhost:8080';
const HOME = 'https://auth.home.example';
const GOOGLE = 'https://accounts.google.example';

/** A provider whose login code is the subject it vouches for. */
function fakeProvider(id: string, issuer: string, displayName: string): OidcProvider {
  return {
    id,
    issuer,
    displayName,
    async begin(returnTo) {
      const flow: OidcFlow = { state: `st-${id}`, nonce: 'no', codeVerifier: 'cv', returnTo };
      return { redirectTo: `${issuer}/authorize?state=st-${id}`, flow };
    },
    async complete(callbackUrl, flow): Promise<OidcClaims> {
      if (callbackUrl.searchParams.get('state') !== flow.state) throw new Error('state mismatch');
      const subject = callbackUrl.searchParams.get('code') ?? '';
      if (subject === 'broken') throw new Error('invalid_grant');
      // Providers differ on the trailing slash; RailTally must not care.
      return { issuer: `${issuer}/`, subject, email: null, name: subject };
    },
  };
}

async function world() {
  const t = testApp(
    { modes: ['local', 'oidc'] },
    { oidc: [fakeProvider('default', HOME, 'Home login'), fakeProvider('google', GOOGLE, 'Google')] },
  );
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
  const ada = cookieHeader(cookiesFrom(res));
  const call = (method: string, path: string, who: string, payload?: unknown) =>
    t.app.request(path, {
      method,
      headers: {
        ...(who ? { cookie: who } : {}),
        origin: ORIGIN,
        ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
  /** Links provider `id` as `who`, the provider vouching for `subject`. Returns the redirect. */
  const link = async (id: string, who: string, subject: string, callbackAs = who) => {
    const start = await call('POST', `/api/me/sign-in-methods/oidc/${id}`, who, { returnTo: '/settings?tab=account' });
    expect(start.status).toBe(200);
    const flow = cookieHeader(cookiesFrom(start));
    const path = id === 'default' ? '/auth/oidc/callback' : `/auth/oidc/${id}/callback`;
    const back = await t.app.request(`${path}?code=${subject}&state=st-${id}`, {
      headers: { cookie: [callbackAs, flow].filter(Boolean).join('; ') },
    });
    expect(back.status).toBe(302);
    return back.headers.get('location');
  };
  /** Signs in with provider `id`; returns the response. */
  const ssoLogin = async (id: string, subject: string) => {
    const base = id === 'default' ? '/auth/oidc' : `/auth/oidc/${id}`;
    const start = await t.app.request(`${base}/login`);
    return t.app.request(`${base}/callback?code=${subject}&state=st-${id}`, {
      headers: { cookie: cookieHeader(cookiesFrom(start)) },
    });
  };
  /** Whether a response signed someone in (set a session cookie). */
  const signedIn = (res: Response) => 'railtally_session' in cookiesFrom(res);
  return { ...t, ada, call, link, ssoLogin, signedIn };
}

describe('several sign-in providers', () => {
  it('lists every provider on the login page, each with its own address', async () => {
    const { app } = await world();
    const status = await body(app.request('/api/auth/status'));
    expect(status.oidc).toEqual([
      { id: 'default', name: 'Home login', loginUrl: '/auth/oidc/login' },
      { id: 'google', name: 'Google', loginUrl: '/auth/oidc/google/login' },
    ]);
    const start = await app.request('/auth/oidc/google/login?returnTo=/items');
    expect(start.headers.get('location')).toBe(`${GOOGLE}/authorize?state=st-google`);
  });

  it("won't finish one provider's sign-in at another provider's address", async () => {
    const { app } = await world();
    const start = await app.request('/auth/oidc/google/login');
    const res = await app.request('/auth/oidc/callback?code=ada&state=st-google', {
      headers: { cookie: cookieHeader(cookiesFrom(start)) },
    });
    expect(res.status).toBe(400);
  });
});

describe('linking sign-in methods', () => {
  it('links a provider while signed in, then signs in with it', async () => {
    const { call, ada, link, ssoLogin, signedIn } = await world();
    const before = await body(call('GET', '/api/me/sign-in-methods', ada));
    expect(before.methods).toMatchObject([{ provider: 'local', label: 'Password', usable: true, canRemove: false }]);
    expect(before.providers).toEqual([
      { id: 'default', name: 'Home login' },
      { id: 'google', name: 'Google' },
    ]);
    expect(before.canAddPassword).toBe(false);

    expect(signedIn(await ssoLogin('google', 'ada-g'))).toBe(false); // not linked yet
    expect(await link('google', ada, 'ada-g')).toBe('/settings?tab=account&linked=ok');
    expect(await link('google', ada, 'ada-g')).toBe('/settings?tab=account&linked=already');

    const after = await body(call('GET', '/api/me/sign-in-methods', ada));
    expect(after.methods.map((m: { label: string }) => m.label)).toEqual(['Password', 'Google']);
    expect(after.methods.every((m: { canRemove: boolean }) => m.canRemove)).toBe(true);
    expect(after.providers).toEqual([{ id: 'default', name: 'Home login' }]);

    const viaGoogle = await ssoLogin('google', 'ada-g');
    expect(viaGoogle.status).toBe(302);
    const me = await body(call('GET', '/api/me', cookieHeader(cookiesFrom(viaGoogle))));
    expect(me.user.displayName).toBe('ada');
  });

  it("refuses a sign-in that's another account's, and a link finished by someone else", async () => {
    const { call, ada, link, ssoLogin, signedIn } = await world();
    await call('POST', '/api/admin/accounts', ada, { username: 'bob', password: 'bobs temporary pw' });
    const bobLogin = await call('POST', '/api/auth/login', '', { username: 'bob', password: 'bobs temporary pw' });
    const bob = cookieHeader(cookiesFrom(bobLogin));
    await call('POST', '/api/me/password', bob, {
      currentPassword: 'bobs temporary pw',
      newPassword: 'bobs own password',
    });

    expect(await link('google', ada, 'ada-g')).toContain('linked=ok');
    expect(await link('google', bob, 'ada-g')).toContain('linked=in_use');
    // Ada starts a link, but the browser coming back is signed in as Bob: nothing is linked.
    expect(await link('default', ada, 'ada-h', bob)).toContain('linked=failed');
    expect(await link('default', ada, 'broken')).toContain('linked=failed');
    expect(signedIn(await ssoLogin('default', 'ada-h'))).toBe(false);
  });

  it('needs a browser login to start linking (POST, no API tokens)', async () => {
    const { app, call, ada } = await world();
    expect((await call('POST', '/api/me/sign-in-methods/oidc/google', '', {})).status).toBe(401);
    expect((await call('POST', '/api/me/sign-in-methods/oidc/nope', ada, {})).status).toBe(404);
    const token = await body(call('POST', '/api/tokens', ada, { name: 'cli', scope: 'write' }));
    const res = await app.request('/api/me/sign-in-methods/oidc/google', {
      method: 'POST',
      headers: { authorization: `Bearer ${token.token}`, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(403);
  });

  it('removes a method only while another working one is left, and signs out elsewhere', async () => {
    const { call, ada, link, ssoLogin } = await world();
    const methods = async (who: string) => (await body(call('GET', '/api/me/sign-in-methods', who))).methods;
    const [password] = await methods(ada);
    expect((await call('DELETE', `/api/me/sign-in-methods/${password.id}`, ada)).status).toBe(409);

    await link('google', ada, 'ada-g');
    const google = cookieHeader(cookiesFrom(await ssoLogin('google', 'ada-g')));
    expect((await call('DELETE', `/api/me/sign-in-methods/${password.id}`, google)).status).toBe(204);
    // The password sign-in is gone and the old browser session with it.
    expect(
      (await call('POST', '/api/auth/login', '', { username: 'ada', password: 'a long enough password' })).status,
    ).toBe(401);
    expect((await call('GET', '/api/me', ada)).status).toBe(401);

    const [onlyGoogle] = await methods(google);
    const last = await call('DELETE', `/api/me/sign-in-methods/${onlyGoogle.id}`, google);
    expect(last.status).toBe(409);
    expect((await body(last)).error).toBe('last_method');
  });

  it('adds a password to an account that signs in with a provider', async () => {
    const { call, ada, link, ssoLogin } = await world();
    await link('google', ada, 'ada-g');
    const google = cookieHeader(cookiesFrom(await ssoLogin('google', 'ada-g')));
    const [password] = (await body(call('GET', '/api/me/sign-in-methods', google))).methods;
    await call('DELETE', `/api/me/sign-in-methods/${password.id}`, google);
    expect((await body(call('GET', '/api/me/sign-in-methods', google))).canAddPassword).toBe(true);

    const short = await call('POST', '/api/me/sign-in-methods/password', google, {
      username: 'ada2',
      password: 'short',
    });
    expect(short.status).toBe(400);
    const added = await call('POST', '/api/me/sign-in-methods/password', google, {
      username: 'Ada2',
      password: 'another long password',
    });
    expect(added.status).toBe(201);
    const login = await call('POST', '/api/auth/login', '', { username: 'ada2', password: 'another long password' });
    expect(login.status).toBe(200);
    const again = await call('POST', '/api/me/sign-in-methods/password', google, {
      username: 'ada3',
      password: 'another long password',
    });
    expect(again.status).toBe(409);
  });
});

describe('linking from the login page', () => {
  it('offers to link an unknown sign-in, and links it when they sign in with their password', async () => {
    const { app, call, ssoLogin, signedIn } = await world();
    const back = await ssoLogin('google', 'ada-g');
    expect(back.status).toBe(302);
    expect(signedIn(back)).toBe(false);
    const waiting = cookieHeader(cookiesFrom(back));
    const status = await body(app.request('/api/auth/status', { headers: { cookie: waiting } }));
    expect(status.user).toBeNull();
    expect(status.pendingLink).toEqual({ providerName: 'Google', displayName: 'ada-g', email: null });

    // A wrong password links nothing and keeps the offer.
    const wrong = await call('POST', '/api/auth/login', waiting, { username: 'ada', password: 'nope', link: true });
    expect(wrong.status).toBe(401);
    const res = await call('POST', '/api/auth/login', waiting, {
      username: 'ada',
      password: 'a long enough password',
      link: true,
    });
    expect(res.status).toBe(200);
    expect((await body(res)).linked).toBe('ok');
    const viaGoogle = await ssoLogin('google', 'ada-g');
    expect(signedIn(viaGoogle)).toBe(true);
  });

  it('only links when they say so, and forgets the offer on "Don\'t link"', async () => {
    const { app, call, ssoLogin, signedIn } = await world();
    const waiting = cookieHeader(cookiesFrom(await ssoLogin('google', 'ada-g')));
    const plain = await call('POST', '/api/auth/login', waiting, {
      username: 'ada',
      password: 'a long enough password',
    });
    expect((await body(plain)).linked).toBeNull();
    expect(signedIn(await ssoLogin('google', 'ada-g'))).toBe(false);

    const again = cookieHeader(cookiesFrom(await ssoLogin('google', 'ada-g')));
    expect((await call('DELETE', '/api/auth/pending-link', again)).status).toBe(204);
    expect((await body(app.request('/api/auth/status', { headers: { cookie: again } }))).pendingLink).toBeNull();
    const late = await call('POST', '/api/auth/login', again, {
      username: 'ada',
      password: 'a long enough password',
      link: true,
    });
    expect((await body(late)).linked).toBeNull();
  });

  it('refuses outright when password sign-in is off', async () => {
    const t = testApp({ modes: ['oidc'] }, { oidc: [fakeProvider('google', GOOGLE, 'Google')] });
    const first = await t.app.request('/auth/oidc/google/login');
    const setupBack = await t.app.request('/auth/oidc/google/callback?code=ada&state=st-google', {
      headers: { cookie: cookieHeader(cookiesFrom(first)) },
    });
    await t.app.request(
      '/api/setup',
      json(
        { setupToken: SETUP_TOKEN, method: 'oidc', collectionName: 'Trains', baseCurrency: 'USD' },
        { cookie: cookieHeader(cookiesFrom(setupBack)) },
      ),
    );
    const start = await t.app.request('/auth/oidc/google/login');
    const stranger = await t.app.request('/auth/oidc/google/callback?code=mallory&state=st-google', {
      headers: { cookie: cookieHeader(cookiesFrom(start)) },
    });
    expect(stranger.status).toBe(403);
  });
});

describe('provider settings', () => {
  const base = { RAILTALLY_AUTH_MODES: 'oidc', RAILTALLY_PUBLIC_URL: 'https://r.example' };

  it('reads named providers next to the unnamed one', () => {
    const { auth } = loadConfig({
      ...base,
      RAILTALLY_OIDC_ISSUER: 'https://auth.home.example',
      RAILTALLY_OIDC_CLIENT_ID: 'railtally',
      RAILTALLY_OIDC_CLIENT_SECRET: 's',
      RAILTALLY_OIDC_PROVIDERS: 'Google, pocket',
      RAILTALLY_OIDC_GOOGLE_ISSUER: 'https://accounts.google.com',
      RAILTALLY_OIDC_GOOGLE_CLIENT_ID: 'g-id',
      RAILTALLY_OIDC_GOOGLE_CLIENT_SECRET: 'g-secret',
      RAILTALLY_OIDC_POCKET_ISSUER: 'https://id.example',
      RAILTALLY_OIDC_POCKET_CLIENT_ID: 'p-id',
      RAILTALLY_OIDC_POCKET_NAME: 'Pocket ID',
    });
    expect(auth.oidc).toMatchObject([
      { id: 'default', displayName: 'Single sign-on', tokenAuth: 'client_secret_basic' },
      { id: 'google', displayName: 'Google', issuer: 'https://accounts.google.com', clientSecret: 'g-secret' },
      { id: 'pocket', displayName: 'Pocket ID', tokenAuth: 'none' },
    ]);
  });

  it('needs no unnamed provider when named ones are listed, and names what is missing', () => {
    try {
      loadConfig({ ...base, RAILTALLY_OIDC_PROVIDERS: 'google,bad-name' });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      const msg = (err as Error).message;
      expect(msg).toContain('RAILTALLY_OIDC_GOOGLE_ISSUER is required');
      expect(msg).toContain('RAILTALLY_OIDC_GOOGLE_CLIENT_ID is required');
      expect(msg).toContain('"bad-name" must be letters and numbers only');
      expect(msg).not.toContain('RAILTALLY_OIDC_ISSUER is required');
    }
  });
});
