// Open without signing in (Settings → Sign-in, the maintainer 2026-12-10): the desktop app's window opens
// as the chosen account; on a server, every browser that reaches it under its own address does.
// A real sign-in still wins, and nobody can switch it off and lock themselves out.

import { getInstallSetting, setInstallSetting } from '@railtally/core';
import { afterEach, describe, expect, it } from 'vitest';
import { body, cookieHeader, cookiesFrom, json, runCleanups, SETUP_TOKEN, testApp } from './helpers.ts';

afterEach(runCleanups);

const ORIGIN = 'http://localhost:8080';
const KEY = 'k'.repeat(43);
const SETUP = { method: 'local', username: 'ada', collectionName: 'Trains', baseCurrency: 'USD' };

const STORED = { fromEnv: { methods: false, sessionDays: false } };

function desktop() {
  const t = testApp(STORED);
  t.setup.desktopKey = KEY;
  const inWindow = { 'x-railtally-desktop-key': KEY, host: '127.0.0.1:47817' };
  const status = (headers: Record<string, string> = {}) =>
    body(t.app.request('/api/auth/status', { headers: { host: '127.0.0.1:47817', ...headers } }));
  return { ...t, inWindow, status };
}

describe('desktop app', () => {
  it('sets up with no password and opens without signing in, in its own window only', async () => {
    const d = desktop();
    const res = await d.app.request('/api/setup', json(SETUP, d.inWindow));
    expect(res.status).toBe(201);
    expect(cookiesFrom(res)).toEqual({});

    const mine = await d.status(d.inWindow);
    expect(mine.user.displayName).toBe('ada');
    expect(mine.openedAs).toBe(true);
    expect(mine.desktopApp).toBe(true);
    // Another browser or program on the computer: no key, nobody.
    expect((await d.status()).user).toBeNull();
    expect((await d.status()).desktopApp).toBe(false);
    expect((await d.status({ 'x-railtally-desktop-key': 'wrong' })).user).toBeNull();
    // Its data routes work in the window.
    const me = await d.app.request('/api/me', { headers: d.inWindow });
    expect(me.status).toBe(200);
  });

  it('takes an empty username when there is no password, named Owner (pre-beta review 2026-12-10)', async () => {
    const d = desktop();
    const res = await d.app.request('/api/setup', json({ ...SETUP, username: '' }, d.inWindow));
    expect(res.status).toBe(201);
    expect((await d.status(d.inWindow)).user.displayName).toBe('Owner');
  });

  it('still wants a username with a password', async () => {
    const d = desktop();
    const res = await d.app.request(
      '/api/setup',
      json({ ...SETUP, username: '', askPassword: true, password: 'a long enough password' }, d.inWindow),
    );
    expect((await body(res)).error).toBe('invalid_username');
  });

  it('"Ask for a password" makes the password required and keeps sign-in on', async () => {
    const d = desktop();
    const weak = await d.app.request('/api/setup', json({ ...SETUP, askPassword: true }, d.inWindow));
    expect((await body(weak)).error).toBe('weak_password');
    const res = await d.app.request(
      '/api/setup',
      json({ ...SETUP, askPassword: true, password: 'a long enough password' }, d.inWindow),
    );
    expect(res.status).toBe(201);
    expect(getInstallSetting(d.db, 'signin.open_as')).toBeNull();
    expect((await d.status(d.inWindow)).user).toBeNull();
  });

  it('a password set at setup still opens without signing in unless asked', async () => {
    const d = desktop();
    await d.app.request('/api/setup', json({ ...SETUP, password: 'a long enough password' }, d.inWindow));
    expect((await d.status(d.inWindow)).openedAs).toBe(true);
  });

  it('outside the window, setup still needs the token and asks for a password', async () => {
    const d = desktop();
    const res = await d.app.request('/api/setup', json({ ...SETUP, setupToken: SETUP_TOKEN }));
    expect((await body(res)).error).toBe('weak_password');
  });

  it('turning it off needs another way in first', async () => {
    const d = desktop();
    await d.app.request('/api/setup', json(SETUP, d.inWindow));
    const put = (payload: unknown) =>
      d.app.request('/api/admin/sign-in', {
        method: 'PUT',
        headers: { ...d.inWindow, origin: 'http://127.0.0.1:47817', 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    // Session length can still be changed with no password (opening as them is their way in).
    expect((await put({ sessionDays: 60 })).status).toBe(200);
    expect((await body(put({ openAs: null }))).error).toBe('locked_out');
    const added = await d.app.request('/api/me/sign-in-methods/password', {
      method: 'POST',
      headers: { ...d.inWindow, origin: 'http://127.0.0.1:47817', 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'ada', password: 'a long enough password' }),
    });
    expect(added.status).toBe(201);
    const off = await put({ openAs: null });
    expect(off.status).toBe(200);
    expect((await body(off)).openAs).toBeNull();
    expect((await d.status(d.inWindow)).user).toBeNull();
  });
});

describe('server on the network', () => {
  async function server() {
    const t = testApp(STORED);
    const res = await t.app.request(
      '/api/setup',
      json({ ...SETUP, setupToken: SETUP_TOKEN, password: 'a long enough password' }),
    );
    const ada = cookieHeader(cookiesFrom(res));
    const put = (payload: unknown, who = ada) =>
      t.app.request('/api/admin/sign-in', {
        method: 'PUT',
        headers: { cookie: who, origin: ORIGIN, 'content-type': 'application/json', host: 'localhost:8080' },
        body: JSON.stringify(payload),
      });
    const status = (host: string, cookie?: string) =>
      body(t.app.request('/api/auth/status', { headers: { host, ...(cookie ? { cookie } : {}) } }));
    const adaId = (await status('localhost:8080', ada)).user.id as string;
    return { ...t, ada, adaId, put, status };
  }

  it('is off until an administrator turns it on, then opens as the chosen account', async () => {
    const s = await server();
    expect((await s.status('192.168.1.20:8080')).user).toBeNull();
    const on = await s.put({ openAs: s.adaId });
    expect(on.status).toBe(200);
    expect(await body(on)).toMatchObject({ openAs: { userId: s.adaId }, openAsScope: 'network' });

    for (const host of ['192.168.1.20:8080', 'localhost:8080', '[fd00::5]:8080']) {
      const st = await s.status(host);
      expect(st.user?.id).toBe(s.adaId);
      expect(st.openedAs).toBe(true);
    }
    // A name the server wasn't set up under: possibly a web page pointing its own name at the
    // server (DNS rebinding), so nobody.
    expect((await s.status('evil.example:8080')).user).toBeNull();
    // A real sign-in wins and isn't "opened as".
    expect((await s.status('localhost:8080', s.ada)).openedAs).toBe(false);
  });

  it('refuses an account that does not exist, and turns off', async () => {
    const s = await server();
    expect((await s.put({ openAs: '0190a3b4-0000-7000-8000-000000000000' })).status).toBe(400);
    await s.put({ openAs: s.adaId });
    expect((await s.put({ openAs: null })).status).toBe(200);
    expect((await s.status('192.168.1.20:8080')).user).toBeNull();
  });

  it('never applies to API tokens: they sign in with the token only', async () => {
    const s = await server();
    await s.put({ openAs: s.adaId });
    const res = await s.app.request('/api/me', { headers: { host: 'localhost:8080', authorization: 'Bearer nope' } });
    expect(res.status).toBe(401);
  });

  it('ignores a choice made in the desktop app (a restored desktop backup)', async () => {
    const s = await server();
    setInstallSetting(s.db, 'signin.open_as', { userId: s.adaId, scope: 'app' });
    expect((await s.status('192.168.1.20:8080')).user).toBeNull();
    expect(
      (await body(s.app.request('/api/admin/sign-in', { headers: { cookie: s.ada, host: 'localhost:8080' } }))).openAs,
    ).toBeNull();
  });

  it('a refused save changes nothing', async () => {
    const t = testApp({ fromEnv: { methods: false, sessionDays: true } });
    const res = await t.app.request(
      '/api/setup',
      json({ ...SETUP, setupToken: SETUP_TOKEN, password: 'a long enough password' }),
    );
    const ada = cookieHeader(cookiesFrom(res));
    const me = await body(t.app.request('/api/me', { headers: { cookie: ada } }));
    const put = await t.app.request('/api/admin/sign-in', {
      method: 'PUT',
      headers: { cookie: ada, origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ openAs: me.user.id, sessionDays: 5 }),
    });
    expect(put.status).toBe(409);
    expect(getInstallSetting(t.db, 'signin.open_as')).toBeNull();
  });
});

describe('desktop owner with no password', () => {
  async function withOwner() {
    const d = desktop();
    await d.app.request('/api/setup', json(SETUP, d.inWindow));
    const headers = { ...d.inWindow, origin: 'http://127.0.0.1:47817', 'content-type': 'application/json' };
    const call = (method: string, path: string, payload?: unknown, h: Record<string, string> = headers) =>
      d.app.request(path, { method, headers: h, body: payload === undefined ? undefined : JSON.stringify(payload) });
    const collectionId = (await body(call('GET', '/api/collections'))).collections[0].id as string;
    return { ...d, headers, call, collectionId };
  }

  it("can't move opening without sign-in to another account and lose their own way in", async () => {
    const o = await withOwner();
    // Bob joins with an invite link from another browser, with his own password.
    const made = await body(o.call('POST', `/api/collections/${o.collectionId}/invites`, { role: 'viewer' }));
    const token = String(made.link).split('/invite/')[1];
    const joined = await o.call(
      'POST',
      `/api/invites/${token}/accept`,
      { username: 'bob', password: 'a long enough password' },
      { host: '127.0.0.1:47817', origin: 'http://127.0.0.1:47817', 'content-type': 'application/json' },
    );
    expect(joined.status).toBe(200);
    const people = await body(o.call('GET', '/api/admin/accounts'));
    const bob = people.accounts.find((a: { displayName: string }) => a.displayName === 'bob').id as string;
    expect((await body(o.call('PUT', '/api/admin/sign-in', { openAs: bob }))).error).toBe('locked_out');
    expect(getInstallSetting(o.db, 'signin.open_as')?.userId).not.toBe(bob);
  });

  it("won't open as an account that still has a temporary password", async () => {
    const o = await withOwner();
    const made = await o.call('POST', '/api/admin/accounts', { username: 'grace', password: 'temporary password' });
    const grace = (await body(made)).account.id as string;
    const put = await o.call('PUT', '/api/admin/sign-in', { openAs: grace });
    expect(put.status).toBe(400);
    expect((await body(put)).message).toMatch(/temporary password/);
  });
});

describe('invites while opened without signing in', () => {
  it('offer the person with the link their own account, not the one it opened as', async () => {
    const t = testApp(STORED);
    const res = await t.app.request(
      '/api/setup',
      json({ ...SETUP, setupToken: SETUP_TOKEN, password: 'a long enough password' }),
    );
    const ada = cookieHeader(cookiesFrom(res));
    const h = { cookie: ada, origin: ORIGIN, 'content-type': 'application/json', host: 'localhost:8080' };
    const me = await body(t.app.request('/api/me', { headers: h }));
    await t.app.request('/api/admin/sign-in', {
      method: 'PUT',
      headers: h,
      body: JSON.stringify({ openAs: me.user.id }),
    });
    const cid = (await body(t.app.request('/api/collections', { headers: h }))).collections[0].id;
    const made = await body(
      t.app.request(`/api/collections/${cid}/invites`, {
        method: 'POST',
        headers: h,
        body: JSON.stringify({ role: 'editor' }),
      }),
    );
    const token = String(made.link).split('/invite/')[1];
    const lan = { host: '192.168.1.20:8080', origin: 'http://192.168.1.20:8080', 'content-type': 'application/json' };
    expect((await body(t.app.request(`/api/invites/${token}`, { headers: lan }))).user).toBeNull();
    const joined = await t.app.request(`/api/invites/${token}/accept`, {
      method: 'POST',
      headers: { ...lan, 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ username: 'grace', password: 'another long password' }),
    });
    expect(joined.status).toBe(200);
    const grace = await body(
      t.app.request('/api/me', { headers: { cookie: cookieHeader(cookiesFrom(joined)), host: 'localhost:8080' } }),
    );
    expect(grace.user.displayName).toBe('grace');
  });
});

describe('behind a reverse proxy', () => {
  it("checks the address the browser used (X-Forwarded-Host), not the proxy's upstream Host", async () => {
    const t = testApp({ ...STORED, trustedProxies: ['10.0.0.2'] });
    const res = await t.app.request(
      '/api/setup',
      json({ ...SETUP, setupToken: SETUP_TOKEN, password: 'a long enough password' }),
    );
    const ada = cookieHeader(cookiesFrom(res));
    const h = { cookie: ada, origin: ORIGIN, 'content-type': 'application/json', host: 'localhost:8080' };
    const me = await body(t.app.request('/api/me', { headers: h }));
    await t.app.request('/api/admin/sign-in', {
      method: 'PUT',
      headers: h,
      body: JSON.stringify({ openAs: me.user.id }),
    });
    const via = (forwardedHost: string) =>
      body(
        t.app.request('/api/auth/status', {
          headers: { host: '127.0.0.1:8080', 'x-test-peer': '10.0.0.2', 'x-forwarded-host': forwardedHost },
        }),
      );
    expect((await via('evil.example')).user).toBeNull();
    expect((await via('localhost:8080')).user?.id).toBe(me.user.id);
    // Every entry must pass: a client-sent value or another hop can only make it stricter.
    expect((await via('localhost:8080, evil.example')).user).toBeNull();
    expect((await via('evil.example, 10.0.0.2')).user).toBeNull();
    expect((await via('localhost:8080, 10.0.0.2:8080')).user?.id).toBe(me.user.id);
    // And the Host must pass anyway.
    const named = await body(
      t.app.request('/api/auth/status', {
        headers: { host: 'evil.example', 'x-test-peer': '10.0.0.2', 'x-forwarded-host': 'localhost:8080' },
      }),
    );
    expect(named.user).toBeNull();
  });
});
