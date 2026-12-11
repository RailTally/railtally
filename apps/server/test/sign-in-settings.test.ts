// Settings → Admin → Sign-in (data-model §13 2026-12-10): stored sign-in choices, environment
// variables winning, Test sign-in, and never locking the administrator out.

import { getInstallSetting, type StoredSsoValue, setInstallSetting } from '@railtally/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { OidcClaims, OidcFlow, OidcProvider } from '../src/auth/oidc.ts';
import type { OidcConfig } from '../src/config.ts';
import { body, cookieHeader, cookiesFrom, json, runCleanups, SETUP_TOKEN, testApp } from './helpers.ts';

afterEach(runCleanups);

const ORIGIN = 'http://localhost:8080';
const HOME = 'https://auth.home.example';

/** Runs while a provider is answering (to change settings in the middle of a sign-in). */
let duringExchange: (() => unknown) | null = null;
afterEach(() => {
  duringExchange = null;
});

/** A provider whose login code is the subject it vouches for; "broken" fails. */
function fakeProvider(cfg: OidcConfig): OidcProvider {
  return {
    id: cfg.id,
    issuer: cfg.issuer,
    displayName: cfg.displayName,
    async begin(returnTo) {
      const flow: OidcFlow = { state: 'st', nonce: 'no', codeVerifier: 'cv', returnTo };
      return { redirectTo: `${cfg.issuer}/authorize?state=st`, flow };
    },
    async complete(callbackUrl, flow): Promise<OidcClaims> {
      if (callbackUrl.searchParams.get('state') !== flow.state) throw new Error('state mismatch');
      const subject = callbackUrl.searchParams.get('code') ?? '';
      if (subject === 'broken') throw new Error('invalid_grant');
      if (duringExchange) await duringExchange();
      // A provider that names itself differently from the configured issuer.
      if (subject === 'other-name') return { issuer: 'https://elsewhere.example', subject, email: null, name: subject };
      return { issuer: cfg.issuer, subject, email: null, name: subject };
    },
  };
}

async function world(fromEnv = { methods: false, sessionDays: false }) {
  const t = testApp({ fromEnv }, { makeOidcProvider: (cfg) => fakeProvider(cfg) });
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
  const call = (method: string, path: string, payload?: unknown, who = ada) =>
    t.app.request(path, {
      method,
      headers: {
        ...(who ? { cookie: who } : {}),
        origin: ORIGIN,
        ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
  const save = (payload: unknown) => call('PUT', '/api/admin/sign-in', payload);
  const sso = (extra: Record<string, unknown> = {}) => ({
    name: 'Home login',
    issuer: HOME,
    clientId: 'railtally',
    clientSecret: 'shh-secret',
    publicClient: false,
    ...extra,
  });
  /** Runs Test sign-in with the provider vouching for `subject`; returns where it lands. */
  const test = async (subject: string) => {
    const start = await call('POST', '/api/admin/sign-in/test', { returnTo: '/c/abc/settings?tab=admin' });
    expect(start.status).toBe(200);
    expect((await body(start)).redirectTo).toContain(`${HOME}/authorize`);
    const flow = cookieHeader(cookiesFrom(start));
    const back = await t.app.request(`/auth/oidc/callback?code=${subject}&state=st`, {
      headers: { cookie: [ada, flow].join('; ') },
    });
    expect(back.status).toBe(302);
    return back.headers.get('location');
  };
  const passwordLogin = () =>
    t.app.request('/api/auth/login', json({ username: 'ada', password: 'a long enough password' }));
  return { ...t, ada, call, save, sso, test, passwordLogin };
}

describe('Sign-in settings screen', () => {
  it('starts with passwords on and 30-day sign-ins, and keeps at least one method on', async () => {
    const w = await world();
    const now = await body(w.call('GET', '/api/admin/sign-in'));
    expect(now).toMatchObject({
      fromEnv: { methods: false, sessionDays: false },
      password: true,
      sessionDays: 30,
      sso: null,
      callbackUrl: 'http://localhost:8080/auth/oidc/callback',
    });
    const off = await w.save({ password: false });
    expect(off.status).toBe(400);
    expect((await body(off)).error).toBe('no_method');
    expect((await w.call('GET', '/api/admin/sign-in', undefined, '')).status).toBe(401);
  });

  it('only offers single sign-on after Test sign-in passed with exactly the saved details', async () => {
    const w = await world();
    const saved = await w.save({ sso: w.sso() });
    expect(saved.status).toBe(200);
    const text = await saved.text();
    expect(text).not.toContain('shh-secret'); // the secret never goes back to the browser
    expect(JSON.parse(text).sso).toMatchObject({ hasSecret: true, enabled: false, tested: false });

    expect((await body(w.save({ ssoEnabled: true }))).error).toBe('test_first');

    // A failed test proves nothing.
    expect(await w.test('broken')).toBe('/c/abc/settings?tab=admin&ssotest=failed');
    expect((await body(w.call('GET', '/api/admin/sign-in'))).sso.tested).toBe(false);

    expect(await w.test('ada-at-home')).toBe('/c/abc/settings?tab=admin&ssotest=ok');
    expect((await body(w.call('GET', '/api/admin/sign-in'))).sso.tested).toBe(true);
    const on = await w.save({ ssoEnabled: true });
    expect(on.status).toBe(200);
    const status = await body(w.app.request('/api/auth/status'));
    expect(status.modes).toEqual(['local', 'oidc']);
    expect(status.oidc).toEqual([{ id: 'default', name: 'Home login', loginUrl: '/auth/oidc/login' }]);
    // The sign-in button works without a restart.
    const login = await w.app.request('/auth/oidc/login');
    expect(login.status).toBe(302);
    expect(login.headers.get('location')).toContain(`${HOME}/authorize`);

    // The test linked ada's single sign-on account, so passwords can go.
    expect((await w.save({ password: false })).status).toBe(200);
    expect((await w.passwordLogin()).status).toBe(404);
    const back = await w.app.request('/auth/oidc/callback?code=ada-at-home&state=st', {
      headers: { cookie: cookieHeader(cookiesFrom(login)) },
    });
    expect(back.status).toBe(302);
    expect(cookiesFrom(back).railtally_session).toBeTruthy();
  });

  it('refuses changes that would lock the administrator out, and new details need a new test', async () => {
    const w = await world();
    await w.save({ sso: w.sso() });
    await w.test('someone-else-entirely');
    await w.save({ ssoEnabled: true });
    // Linked, so passwords may go off...
    await w.save({ password: false });
    // ...but new details turn single sign-on off until tested, which would leave no way in.
    const moved = await w.save({ sso: w.sso({ issuer: 'https://new.home.example' }) });
    expect((await body(moved)).error).toBe('test_first');
    const movedOff = await w.save({ sso: w.sso({ issuer: 'https://new.home.example' }), ssoEnabled: false });
    expect((await body(movedOff)).error).toBe('no_method');
    const removed = await w.save({ sso: null, password: true });
    expect(removed.status).toBe(200);
    expect((await body(removed)).sso).toBeNull();
    // Keeping the secret: leaving it out keeps the saved one; a public client needs none.
    await w.save({ sso: w.sso() });
    expect((await body(w.save({ sso: w.sso({ clientSecret: undefined }) }))).sso.hasSecret).toBe(true);
    expect((await body(w.save({ sso: w.sso({ clientSecret: '', publicClient: true }) }))).sso).toMatchObject({
      hasSecret: false,
      publicClient: true,
    });
    const noSecret = await w.save({ sso: w.sso({ clientSecret: '', publicClient: false }) });
    expect(noSecret.status).toBe(400);
    // A saved secret never follows the details to another provider or client.
    await w.save({ sso: w.sso() });
    const elsewhere = await w.save({ sso: w.sso({ issuer: 'https://other.example', clientSecret: undefined }) });
    expect(elsewhere.status).toBe(400);
    const otherClient = await w.save({ sso: w.sso({ clientId: 'someone-else', clientSecret: undefined }) });
    expect(otherClient.status).toBe(400);
    expect((await w.save({ sso: w.sso({ issuer: `${HOME}/`, clientSecret: undefined }) })).status).toBe(200);
  });

  it('refuses turning passwords off when your single sign-on account belongs to nobody yet', async () => {
    const w = await world();
    await w.save({ sso: w.sso() });
    await w.test('ada-at-home');
    await w.save({ ssoEnabled: true });
    // Remove ada's linked account: now passwords are her only way in.
    const methods = await body(w.call('GET', '/api/me/sign-in-methods'));
    const linked = methods.methods.find((m: { provider: string }) => m.provider === 'oidc');
    expect((await w.call('DELETE', `/api/me/sign-in-methods/${linked.id}`)).status).toBe(204);
    const off = await w.save({ password: false });
    expect(off.status).toBe(400);
    expect((await body(off)).error).toBe('locked_out');
  });

  it("doesn't let a sign-in finish with a provider that was turned off meanwhile", async () => {
    const w = await world();
    await w.save({ sso: w.sso() });
    await w.test('ada-at-home');
    await w.save({ ssoEnabled: true });
    const login = await w.app.request('/auth/oidc/login');
    // Turned off while the provider is answering: its answer no longer signs anyone in.
    duringExchange = () => w.save({ ssoEnabled: false });
    const back = await w.app.request('/auth/oidc/callback?code=ada-at-home&state=st', {
      headers: { cookie: cookieHeader(cookiesFrom(login)) },
    });
    expect(back.status).toBe(400);
    expect(cookiesFrom(back).railtally_session).toBeUndefined();

    // Only the button renamed meanwhile: the same provider, so the sign-in still counts.
    await w.save({ ssoEnabled: true });
    const again = await w.app.request('/auth/oidc/login');
    duringExchange = () => w.save({ sso: w.sso({ name: 'Renamed', clientSecret: undefined }) });
    const renamed = await w.app.request('/auth/oidc/callback?code=ada-at-home&state=st', {
      headers: { cookie: cookieHeader(cookiesFrom(again)) },
    });
    expect(renamed.status).toBe(302);
    expect(cookiesFrom(renamed).railtally_session).toBeTruthy();
  });

  it('takes the issuer from a pasted discovery address, and a provider must answer under that issuer', async () => {
    const w = await world();
    const saved = await body(w.save({ sso: w.sso({ issuer: `${HOME}/.well-known/openid-configuration` }) }));
    expect(saved.sso.issuer).toBe(HOME);
    expect(await w.test('other-name')).toBe('/c/abc/settings?tab=admin&ssotest=issuer');
    expect((await body(w.call('GET', '/api/admin/sign-in'))).sso.tested).toBe(false);
  });

  it('never offers a stored provider that is on but untested (a hand-edited database)', async () => {
    const w = await world();
    await w.save({ sso: w.sso() });
    setInstallSetting(w.db, 'signin', {
      ...getInstallSetting(w.db, 'signin'),
      sso: { ...(getInstallSetting(w.db, 'signin').sso as StoredSsoValue), enabled: true },
    });
    const status = await body(w.app.request('/api/auth/status'));
    expect(status.modes).toEqual(['local']);
    expect(status.oidc).toEqual([]);
    expect((await w.app.request('/auth/oidc/login')).status).toBe(404);
    // A stale provider doesn't block saving something else (Codex review of c23e1ce)...
    expect((await w.save({ sessionDays: 7 })).status).toBe(200);
    // ...but turning it on, or turning passwords off, still needs a test.
    expect((await body(w.save({ ssoEnabled: true }))).error).toBe('test_first');
    expect((await body(w.save({ password: false }))).error).toBe('test_first');
  });

  it('applies the session length at the next sign-in', async () => {
    const w = await world();
    expect((await w.save({ sessionDays: 7 })).status).toBe(200);
    const login = await w.passwordLogin();
    expect(login.headers.getSetCookie().join(';')).toMatch(/Max-Age=604800/);
  });

  it('leaves everything to environment variables where they set it', async () => {
    const w = await world({ methods: true, sessionDays: true });
    const now = await body(w.call('GET', '/api/admin/sign-in'));
    expect(now.fromEnv).toEqual({ methods: true, sessionDays: true });
    expect(now.sso).toBeNull();
    expect((await w.save({ password: false })).status).toBe(409);
    expect((await w.save({ sessionDays: 7 })).status).toBe(409);
    expect((await w.call('POST', '/api/admin/sign-in/test', {})).status).toBe(404);
  });
});
