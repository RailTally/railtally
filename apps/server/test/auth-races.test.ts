// Codex adversarial review 2026-12-09, batch 1: a password reset that lands while a sign-in or a
// password change is still checking the old password wins, and a temporary password can't add
// another way in.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { body, cookieHeader, cookiesFrom, json, runCleanups, SETUP_TOKEN, testApp } from './helpers.ts';

/** Runs once, in the middle of the next password check (after reading, before answering). */
const during: { hook: (() => Promise<unknown>) | null } = { hook: null };

vi.mock('../src/auth/passwords.ts', async (original) => {
  const real = await original<typeof import('../src/auth/passwords.ts')>();
  return {
    ...real,
    verifyPassword: async (password: string, hash: string) => {
      const ok = await real.verifyPassword(password, hash);
      const hook = during.hook;
      during.hook = null;
      await hook?.();
      return ok;
    },
  };
});

afterEach(() => {
  during.hook = null;
  return runCleanups();
});

const ORIGIN = 'http://localhost:8080';

async function world() {
  const t = testApp({ modes: ['local', 'oidc'] });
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
  const admin = cookieHeader(cookiesFrom(res));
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
  const grace = await body(
    call('POST', '/api/admin/accounts', admin, {
      username: 'grace',
      password: 'temporary password',
      collectionId: created.collection.id,
      role: 'viewer',
    }),
  );
  const graceId: string = grace.account.id;
  /** The administrator resets Grace's password (the route itself, so it's the real path). */
  const reset = () => call('POST', `/api/admin/accounts/${graceId}/password`, admin, { password: 'reset by admin' });
  return { ...t, admin, call, graceId, reset };
}

describe('a password reset during a password check', () => {
  it('refuses a sign-in with the old password that was still being checked', async () => {
    const t = await world();
    let resetDone: Promise<Response> | undefined;
    during.hook = () => {
      const r = Promise.resolve(t.reset());
      resetDone = r;
      return r;
    };
    const res = await t.call('POST', '/api/auth/login', '', { username: 'grace', password: 'temporary password' });
    expect(resetDone).toBeDefined();
    expect((await (resetDone as Promise<Response>)).status).toBe(200);
    expect(res.status).toBe(401);
    expect('railtally_session' in cookiesFrom(res)).toBe(false);
    // The new password works.
    const fresh = await t.call('POST', '/api/auth/login', '', { username: 'grace', password: 'reset by admin' });
    expect(fresh.status).toBe(200);
  });

  it("doesn't let a password change overwrite a reset that came in while it was checked", async () => {
    const t = await world();
    const login = await t.call('POST', '/api/auth/login', '', { username: 'grace', password: 'temporary password' });
    const grace = cookieHeader(cookiesFrom(login));
    let resetDone: Promise<Response> | undefined;
    during.hook = () => {
      const r = Promise.resolve(t.reset());
      resetDone = r;
      return r;
    };
    const change = await t.call('POST', '/api/me/password', grace, {
      currentPassword: 'temporary password',
      newPassword: 'graces own password',
    });
    expect((await (resetDone as Promise<Response>)).status).toBe(200);
    expect(change.status).toBeGreaterThanOrEqual(400);
    // The reset stands: its password works, the attempted one doesn't, and it's still temporary.
    expect(
      (await t.call('POST', '/api/auth/login', '', { username: 'grace', password: 'graces own password' })).status,
    ).toBe(401);
    const after = await body(t.call('POST', '/api/auth/login', '', { username: 'grace', password: 'reset by admin' }));
    expect(after.user.mustChangePassword).toBe(true);
  });
});

describe('a temporary password', () => {
  it("can't link another sign-in method until they've chosen their own", async () => {
    const { addSignInMethod } = await import('../src/auth/accounts.ts');
    const t = await world();
    expect(() =>
      addSignInMethod(t.db, t.graceId, {
        provider: 'oidc',
        issuer: 'https://idp.example',
        subject: 'g',
        passwordHash: null,
      }),
    ).toThrow(expect.objectContaining({ code: 'must_change_password' }));
    const login = await t.call('POST', '/api/auth/login', '', { username: 'grace', password: 'temporary password' });
    const grace = cookieHeader(cookiesFrom(login));
    const changed = await t.call('POST', '/api/me/password', grace, {
      currentPassword: 'temporary password',
      newPassword: 'graces own password',
    });
    expect(changed.status).toBe(200);
    expect(
      addSignInMethod(t.db, t.graceId, {
        provider: 'oidc',
        issuer: 'https://idp.example',
        subject: 'g',
        passwordHash: null,
      }),
    ).toBe('added');
  });
});

describe('a request already in progress when the password is reset', () => {
  /** Sends `payload` as the body, but only after `gate` resolves (so the reset lands meanwhile). */
  const slowBody = (payload: unknown, gate: Promise<unknown>) =>
    new ReadableStream<Uint8Array>({
      async start(controller) {
        await gate;
        controller.enqueue(new TextEncoder().encode(JSON.stringify(payload)));
        controller.close();
      },
    });

  it("can't create an API token or an invite afterwards (Codex adversarial review of a4044cb)", async () => {
    const t = await world();
    const collectionId = (await body(t.call('GET', '/api/collections', t.admin))).collections[0].id;
    // The administrator is Ada; an administrator resets Ada's own password from the command line.
    const { resetPasswordCommand } = await import('../src/reset-password.ts');
    const send = (path: string, payload: unknown) => {
      let open!: () => void;
      const gate = new Promise<void>((r) => {
        open = r;
      });
      const res = t.app.request(path, {
        method: 'POST',
        headers: { cookie: t.admin, origin: ORIGIN, 'content-type': 'application/json' },
        body: slowBody(payload, gate),
        duplex: 'half',
      } as RequestInit);
      return { res, open };
    };
    const token = send('/api/tokens', { name: 'late', scope: 'read', collectionId });
    const invite = send(`/api/collections/${collectionId}/invites`, { role: 'viewer' });
    await new Promise((r) => setTimeout(r, 20));
    await resetPasswordCommand(t.db, 'ada');
    token.open();
    invite.open();
    expect((await token.res).status).toBe(401);
    expect((await invite.res).status).toBe(401);
    expect(t.db.$client.prepare('select count(*) as n from api_tokens').get()).toEqual({ n: 0 });
    expect(t.db.$client.prepare('select count(*) as n from invites').get()).toEqual({ n: 0 });
  });
});
