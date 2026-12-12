import { schema } from '@railtally/db';
import { afterEach, describe, expect, it } from 'vitest';
import { body, cookieHeader, cookiesFrom, json, runCleanups, SETUP_TOKEN, testApp } from './helpers.ts';

afterEach(runCleanups);

const ORIGIN = 'http://localhost:8080';

async function withOwner() {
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
  return { ...t, cookie, call, collectionId: created.collection.id as string, ownerId: created.user.id as string };
}

describe('invite links', () => {
  it('lets someone create an account from the link and join with its role, once', async () => {
    const t = await withOwner();
    const made = await body(t.call('POST', `/api/collections/${t.collectionId}/invites`, { role: 'editor' }));
    const token = String(made.link).split('/invite/')[1] as string;
    expect(made.link).toMatch(/\/invite\//);

    // A stranger opens the link: what is it for?
    const info = await body(t.call('GET', `/api/invites/${token}`, undefined, ''));
    expect(info).toMatchObject({
      collectionName: 'Riverside Club',
      role: 'editor',
      invitedBy: 'ada',
      problem: null,
      user: null,
    });

    const joined = await t.call(
      'POST',
      `/api/invites/${token}/accept`,
      { username: 'grace', password: 'another long password', displayName: 'Grace' },
      '',
    );
    expect(joined.status).toBe(200);
    const graceCookie = cookieHeader(cookiesFrom(joined));
    expect((await body(joined)).collectionId).toBe(t.collectionId);
    const theirs = await body(t.call('GET', '/api/collections', undefined, graceCookie));
    expect(theirs.collections).toEqual([{ id: t.collectionId, name: 'Riverside Club', role: 'editor' }]);

    // Used once.
    const again = await t.call(
      'POST',
      `/api/invites/${token}/accept`,
      { username: 'x', password: 'long enough pass' },
      '',
    );
    expect(again.status).toBe(409);
    expect((await body(t.call('GET', `/api/invites/${token}`, undefined, ''))).problem).toBe('used');
  });

  it('refuses a password longer than sign-in accepts, so nobody is locked out (TS-1)', async () => {
    const t = await withOwner();
    const made = await body(t.call('POST', `/api/collections/${t.collectionId}/invites`, { role: 'editor' }));
    const token = String(made.link).split('/invite/')[1] as string;
    const tooLong = 'x'.repeat(1025);
    const refused = await t.call('POST', `/api/invites/${token}/accept`, { username: 'grace', password: tooLong }, '');
    expect(refused.status).toBe(400);
    expect((await body(refused)).error).toBe('long_password');
    expect(t.db.select().from(schema.users).all()).toHaveLength(1);

    // The longest allowed one works, and signs in afterwards.
    const longest = 'y'.repeat(1024);
    const joined = await t.call('POST', `/api/invites/${token}/accept`, { username: 'grace', password: longest }, '');
    expect(joined.status).toBe(200);
    const login = await t.call('POST', '/api/auth/login', { username: 'grace', password: longest }, '');
    expect(login.status).toBe(200);
  });

  it('leaves no account behind for the one who loses a race for the same link (Codex review #39)', async () => {
    const t = await withOwner();
    const made = await body(t.call('POST', `/api/collections/${t.collectionId}/invites`, { role: 'editor' }));
    const token = String(made.link).split('/invite/')[1] as string;
    const join = (username: string) =>
      t.call('POST', `/api/invites/${token}/accept`, { username, password: 'another long password' }, '');
    const [a, b] = await Promise.all([join('grace'), join('hedy')]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const names = (t.db.select().from(schema.users).all() as { displayName: string }[]).map((u) => u.displayName);
    expect(names.sort()).toEqual(['ada', a.status === 200 ? 'grace' : 'hedy']);
  });

  it('can be cancelled, and only owners make them', async () => {
    const t = await withOwner();
    const made = await body(t.call('POST', `/api/collections/${t.collectionId}/invites`, { role: 'viewer' }));
    const listed = await body(t.call('GET', `/api/collections/${t.collectionId}/people`));
    expect(listed.invites).toHaveLength(1);
    expect((await t.call('DELETE', `/api/collections/${t.collectionId}/invites/${made.id}`)).status).toBe(204);
    const token = String(made.link).split('/invite/')[1];
    expect((await body(t.call('GET', `/api/invites/${token}`, undefined, ''))).problem).toBe('revoked');

    // A viewer can see who's in but can't invite or change roles.
    const second = await body(t.call('POST', `/api/collections/${t.collectionId}/invites`, { role: 'viewer' }));
    const viewer = await t.call(
      'POST',
      `/api/invites/${String(second.link).split('/invite/')[1]}/accept`,
      { username: 'vic', password: 'a long password here' },
      '',
    );
    const viewerCookie = cookieHeader(cookiesFrom(viewer));
    expect((await t.call('GET', `/api/collections/${t.collectionId}/people`, undefined, viewerCookie)).status).toBe(
      200,
    );
    expect(
      (await t.call('POST', `/api/collections/${t.collectionId}/invites`, { role: 'editor' }, viewerCookie)).status,
    ).toBe(403);
  });
});

describe('people in a collection', () => {
  it('changes roles, keeps one owner, adds accounts, and lets people leave', async () => {
    const t = await withOwner();
    const base = `/api/collections/${t.collectionId}/people`;
    // The only owner can't step down or leave.
    expect((await t.call('PATCH', `${base}/${t.ownerId}`, { role: 'editor' })).status).toBe(409);
    expect((await t.call('DELETE', `${base}/${t.ownerId}`)).status).toBe(409);

    const invite = await body(t.call('POST', `/api/collections/${t.collectionId}/invites`, { role: 'viewer' }));
    const grace = await t.call(
      'POST',
      `/api/invites/${String(invite.link).split('/invite/')[1]}/accept`,
      { username: 'grace', password: 'another long password' },
      '',
    );
    const graceCookie = cookieHeader(cookiesFrom(grace));
    const graceId = (await body(t.call('GET', '/api/me', undefined, graceCookie))).user.id;

    expect((await t.call('PATCH', `${base}/${graceId}`, { role: 'owner' })).status).toBe(200);
    // Now there are two owners, so the first can step down.
    expect((await t.call('PATCH', `${base}/${t.ownerId}`, { role: 'editor' })).status).toBe(200);
    // Grace leaves? She's the last owner now, so no.
    expect((await t.call('DELETE', `${base}/${graceId}`, undefined, graceCookie)).status).toBe(409);

    // A new collection of Grace's: she adds Ada, who already has an account.
    const mine = await body(
      t.call('POST', '/api/collections', { name: "Grace's HO", baseCurrency: 'USD' }, graceCookie),
    );
    // Only administrators see the list of accounts (L2 review A9); Ada set up the install.
    expect((await t.call('GET', '/api/accounts', undefined, graceCookie)).status).toBe(403);
    const accounts = await body(t.call('GET', '/api/accounts'));
    expect(accounts.accounts.map((a: { displayName: string }) => a.displayName).sort()).toEqual(['ada', 'grace']);
    const added = await t.call(
      'POST',
      `/api/collections/${mine.collection.id}/people`,
      { userId: t.ownerId, role: 'viewer' },
      graceCookie,
    );
    expect(added.status).toBe(201);
    // Ada leaves it again.
    expect((await t.call('DELETE', `/api/collections/${mine.collection.id}/people/${t.ownerId}`)).status).toBe(204);
  });
});
