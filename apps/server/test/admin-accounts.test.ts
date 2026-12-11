import { afterEach, describe, expect, it } from 'vitest';
import { giveAdminPasswordCommand, resetPasswordCommand } from '../src/reset-password.ts';
import { body, cookieHeader, cookiesFrom, json, runCleanups, SETUP_TOKEN, testApp } from './helpers.ts';

afterEach(runCleanups);

const ORIGIN = 'http://localhost:8080';

async function withAdmin() {
  const t = testApp();
  const res = await t.app.request(
    '/api/setup',
    json({
      setupToken: SETUP_TOKEN,
      method: 'local',
      username: 'ada',
      password: 'a long enough password',
      collectionName: 'Riverside Club',
      baseCurrency: 'USD',
    }),
  );
  const created = await body(res);
  const cookie = cookieHeader(cookiesFrom(res));
  const call = (method: string, path: string, payload?: unknown, who = cookie) =>
    t.app.request(path, {
      method,
      headers: {
        ...(who ? { cookie: who } : {}),
        origin: ORIGIN,
        ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
  const login = async (username: string, password: string) => {
    const r = await call('POST', '/api/auth/login', { username, password }, '');
    return { status: r.status, cookie: cookieHeader(cookiesFrom(r)), user: (await body(r)).user };
  };
  return { ...t, cookie, call, login, collectionId: created.collection.id as string, adminId: created.user.id };
}

describe('administrators managing accounts', () => {
  it('creates an account that must pick its own password before doing anything', async () => {
    const t = await withAdmin();
    const made = await t.call('POST', '/api/admin/accounts', {
      username: 'Grace',
      displayName: 'Grace H',
      password: 'temporary password',
      collectionId: t.collectionId,
      role: 'viewer',
    });
    expect(made.status).toBe(201);
    expect((await body(made)).account).toMatchObject({ displayName: 'Grace H', mustChangePassword: true });
    expect(
      (await t.call('POST', '/api/admin/accounts', { username: 'grace', password: 'another password' })).status,
    ).toBe(409);

    const grace = await t.login('grace', 'temporary password');
    expect(grace.user.mustChangePassword).toBe(true);
    // Locked to the password change until they pick their own.
    const blocked = await t.call('GET', '/api/collections', undefined, grace.cookie);
    expect(blocked.status).toBe(403);
    expect((await body(blocked)).error).toBe('password_change_required');
    // Routes that check collection access themselves are blocked too (L2 review A1).
    for (const path of [
      `/api/collections/${t.collectionId}/items`,
      `/api/collections/${t.collectionId}/orders`,
      `/api/collections/${t.collectionId}/settings`,
    ]) {
      const res = await t.call('GET', path, undefined, grace.cookie);
      expect([path, res.status]).toEqual([path, 403]);
      expect((await body(res)).error).toBe('password_change_required');
    }
    // Status and sign-out stay open.
    expect((await t.call('GET', '/api/auth/status', undefined, grace.cookie)).status).toBe(200);
    expect((await body(t.call('GET', '/api/me/account', undefined, grace.cookie))).username).toBe('grace');

    const same = await t.call(
      'POST',
      '/api/me/password',
      { currentPassword: 'temporary password', newPassword: 'temporary password' },
      grace.cookie,
    );
    expect(same.status).toBe(400);
    const changed = await t.call(
      'POST',
      '/api/me/password',
      { currentPassword: 'temporary password', newPassword: 'graces own password' },
      grace.cookie,
    );
    expect(changed.status).toBe(200);
    const theirs = await body(t.call('GET', '/api/collections', undefined, grace.cookie));
    expect(theirs.collections).toEqual([{ id: t.collectionId, name: 'Riverside Club', role: 'viewer' }]);
    expect((await t.login('grace', 'temporary password')).status).toBe(401);
    expect((await t.login('grace', 'graces own password')).user.mustChangePassword).toBe(false);
  });

  it('promotes and demotes administrators, always keeping one', async () => {
    const t = await withAdmin();
    const grace = (await body(t.call('POST', '/api/admin/accounts', { username: 'grace', password: 'temporary pass' })))
      .account;
    // Only administrators reach these.
    const graceLogin = await t.login('grace', 'temporary pass');
    await t.call(
      'POST',
      '/api/me/password',
      { currentPassword: 'temporary pass', newPassword: 'graces own password' },
      graceLogin.cookie,
    );
    expect((await t.call('GET', '/api/admin/accounts', undefined, graceLogin.cookie)).status).toBe(403);

    // The only administrator can't step down.
    const alone = await t.call('PATCH', `/api/admin/accounts/${t.adminId}`, { isInstanceAdmin: false });
    expect(alone.status).toBe(409);
    expect((await body(alone)).error).toBe('last_admin');

    const promoted = await body(t.call('PATCH', `/api/admin/accounts/${grace.id}`, { isInstanceAdmin: true }));
    expect(promoted.accounts.filter((a: { isInstanceAdmin: boolean }) => a.isInstanceAdmin)).toHaveLength(2);
    expect((await t.call('GET', '/api/admin/accounts', undefined, graceLogin.cookie)).status).toBe(200);

    // Now the first one can step down; Grace is the administrator.
    expect((await t.call('PATCH', `/api/admin/accounts/${t.adminId}`, { isInstanceAdmin: false })).status).toBe(200);
    expect((await t.call('GET', '/api/admin/accounts')).status).toBe(403);
    expect(
      (await t.call('PATCH', `/api/admin/accounts/${grace.id}`, { isInstanceAdmin: false }, graceLogin.cookie)).status,
    ).toBe(409);
  });

  it('sets a temporary password, signing them out everywhere', async () => {
    const t = await withAdmin();
    const grace = (await body(t.call('POST', '/api/admin/accounts', { username: 'grace', password: 'temporary pass' })))
      .account;
    const first = await t.login('grace', 'temporary pass');
    await t.call(
      'POST',
      '/api/me/password',
      { currentPassword: 'temporary pass', newPassword: 'graces own password' },
      first.cookie,
    );
    const reset = await t.call('POST', `/api/admin/accounts/${grace.id}/password`, { password: 'second temporary' });
    expect(reset.status).toBe(200);
    expect((await t.call('GET', '/api/me', undefined, first.cookie)).status).toBe(401);
    expect((await t.login('grace', 'second temporary')).user.mustChangePassword).toBe(true);
    // Not for your own account, and not too short.
    expect(
      (await t.call('POST', `/api/admin/accounts/${t.adminId}/password`, { password: 'long enough one' })).status,
    ).toBe(400);
    expect((await t.call('POST', `/api/admin/accounts/${grace.id}/password`, { password: 'short' })).status).toBe(400);
  });

  it('never lets API tokens manage accounts, even a full write token', async () => {
    const t = await withAdmin();
    const made = await body(t.call('POST', '/api/tokens', { name: 'x', scope: 'write', collectionId: t.collectionId }));
    const auth = { authorization: `Bearer ${made.token}` };
    expect((await t.app.request('/api/admin/accounts', { headers: auth })).status).toBe(403);
    const create = await t.app.request('/api/admin/accounts', {
      ...json({ username: 'grace', password: 'temporary pass' }, auth),
    });
    expect(create.status).toBe(403);
  });

  it('only adds a new account to a collection the administrator owns', async () => {
    const t = await withAdmin();
    const res = await t.call('POST', '/api/admin/accounts', {
      username: 'grace',
      password: 'temporary pass',
      collectionId: '01a21d38-215d-788d-9b7c-e1977498c6d2',
    });
    expect(res.status).toBe(403);
  });
});

describe('reset-password on the server command line', () => {
  it('lists password accounts and gives one a temporary password', async () => {
    const t = await withAdmin();
    const listing = await resetPasswordCommand(t.db, undefined);
    expect(listing).toContain('ada  (ada, administrator)');
    await expect(resetPasswordCommand(t.db, 'nobody')).rejects.toThrow(/No account signs in as "nobody"/);

    const out = await resetPasswordCommand(t.db, 'ADA');
    const temp = /: (\S{4}-\S{4}-\S{4})\n/.exec(out)?.[1] as string;
    expect(temp).toBeTruthy();
    // The old session is gone and the old password no longer works.
    expect((await t.call('GET', '/api/me')).status).toBe(401);
    expect((await t.login('ada', 'a long enough password')).status).toBe(401);
    const back = await t.login('ada', temp);
    expect(back.user).toMatchObject({ isInstanceAdmin: true, mustChangePassword: true });
    // An administrator on a temporary password can't reach admin routes either (L2 review A1).
    for (const path of ['/api/admin/settings', '/api/admin/archives', '/api/admin/accounts']) {
      const res = await t.call('GET', path, undefined, back.cookie);
      expect([path, res.status]).toEqual([path, 403]);
    }
  });

  it('gives an administrator with no password a username and a temporary password (pre-beta review)', async () => {
    const t = await withAdmin();
    const admin = t.db.$client.prepare('select id from users').get() as { id: string };
    // Already has a password: use the plain command.
    await expect(giveAdminPasswordCommand(t.db, admin.id, 'other')).rejects.toThrow(/already signs in as "ada"/);
    // Like a Windows app's account restored on Docker, or single sign-on only: no password.
    t.db.$client.prepare('delete from user_identities').run();
    const listing = await resetPasswordCommand(t.db, undefined);
    expect(listing).toContain('No accounts sign in with a password');
    expect(listing).toContain(`${admin.id}  (ada)`);
    await expect(giveAdminPasswordCommand(t.db, 'nope', 'ada')).rejects.toThrow(/No active administrator/);
    await expect(giveAdminPasswordCommand(t.db, admin.id, undefined)).rejects.toThrow(/Give a username/);

    // Password sign-in off (here by the environment): it says how to turn it on.
    const off = await giveAdminPasswordCommand(t.db, admin.id, 'ada.off', { passwordsOn: false });
    expect(off).toContain('RAILTALLY_AUTH_MODES=local');
    t.db.$client.prepare("delete from user_identities where provider = 'local'").run();
    t.db.$client.prepare('update users set must_change_password = 0').run();
    // Two runs at once for the same person: one sets a password, the other says so instead of
    // printing one that won't work (Codex review of 2ad22ab).
    const both = await Promise.allSettled([
      giveAdminPasswordCommand(t.db, admin.id, 'ada.twice'),
      giveAdminPasswordCommand(t.db, admin.id, 'ada.twice'),
    ]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(both.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { message: expect.stringMatching(/has a password now/) },
    });
    const winner = (both.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<string>).value;
    const twice = /password: (\S{4}-\S{4}-\S{4})/.exec(winner)?.[1] as string;
    expect((await t.login('ada.twice', twice)).user).toMatchObject({ isInstanceAdmin: true });
    t.db.$client.prepare("delete from user_identities where provider = 'local'").run();
    t.db.$client.prepare('update users set must_change_password = 0').run();
    const out = await giveAdminPasswordCommand(t.db, admin.id, 'Ada.Lovelace');
    const temp = /password: (\S{4}-\S{4}-\S{4})/.exec(out)?.[1] as string;
    expect(temp).toBeTruthy();
    expect((await t.call('GET', '/api/me')).status).toBe(401);
    const back = await t.login('ada.lovelace', temp);
    expect(back.user).toMatchObject({ isInstanceAdmin: true, mustChangePassword: true });
  });
});
