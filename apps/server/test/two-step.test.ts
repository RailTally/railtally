import { setInstallSetting } from '@railtally/core';
import { afterEach, describe, expect, it } from 'vitest';
import { listSessions } from '../src/auth/accounts.ts';
import { type SecurityInputs, securityFindings } from '../src/auth/security-check.ts';
import { base32Decode, base32Encode, isTwoStepOn, matchingStep, totpCode } from '../src/auth/two-step.ts';
import { giveAdminPasswordCommand, resetPasswordCommand } from '../src/reset-password.ts';
import { body, cookieHeader, cookiesFrom, json, runCleanups, SETUP_TOKEN, testApp } from './helpers.ts';

afterEach(runCleanups);

const ORIGIN = 'http://localhost:8080';
const PASSWORD = 'a long enough password';

describe('authenticator codes (RFC 6238)', () => {
  // The RFC's own test secret "12345678901234567890" and times (SHA-1, 8 digits there; we use the last 6).
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  it('matches the RFC test vectors', () => {
    expect(totpCode(secret, Math.floor(59 / 30))).toBe('287082');
    expect(totpCode(secret, Math.floor(1111111109 / 30))).toBe('081804');
    expect(totpCode(secret, Math.floor(20000000000 / 30))).toBe('353130');
  });
  it('round-trips base32', () => {
    expect(base32Decode(base32Encode(Buffer.from('hello world'))).toString()).toBe('hello world');
  });
  it('accepts one step either side and no more', () => {
    const now = 1_000_000_000_000;
    const step = Math.floor(now / 30_000);
    expect(matchingStep(secret, totpCode(secret, step), now)).toBe(step);
    expect(matchingStep(secret, totpCode(secret, step - 1), now)).toBe(step - 1);
    expect(matchingStep(secret, totpCode(secret, step + 1), now)).toBe(step + 1);
    expect(matchingStep(secret, totpCode(secret, step + 2), now)).toBeNull();
    expect(matchingStep(secret, '12345', now)).toBeNull();
    expect(matchingStep(secret, 'abcdef', now)).toBeNull();
  });
});

async function withUser() {
  const t = testApp();
  const res = await t.app.request(
    '/api/setup',
    json({
      setupToken: SETUP_TOKEN,
      method: 'local',
      username: 'ada',
      password: PASSWORD,
      collectionName: 'Trains',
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
  const login = async (payload: Record<string, unknown>) => {
    const r = await call('POST', '/api/auth/login', { username: 'ada', password: PASSWORD, ...payload }, '');
    return { status: r.status, cookie: cookieHeader(cookiesFrom(r)), body: await body(r) };
  };
  return { ...t, cookie, call, login, userId: created.user.id as string };
}

/** Turns two-step sign-in on and returns its secret and recovery codes. */
async function turnOn(t: Awaited<ReturnType<typeof withUser>>) {
  const start = await body(t.call('POST', '/api/me/two-step/start', { password: PASSWORD }));
  const secret = start.secret as string;
  const done = await t.call('POST', '/api/me/two-step/confirm', {
    code: totpCode(secret, Math.floor(Date.now() / 30_000)),
  });
  expect(done.status).toBe(200);
  return { secret, recovery: (await body(done)).recoveryCodes as string[], otpauthUrl: start.otpauthUrl as string };
}

describe('two-step sign-in', () => {
  it('needs the password to start, and is not on until a code is confirmed', async () => {
    const t = await withUser();
    expect((await t.call('POST', '/api/me/two-step/start', { password: 'wrong wrong wrong' })).status).toBe(400);
    const start = await body(t.call('POST', '/api/me/two-step/start', { password: PASSWORD }));
    expect(start.otpauthUrl).toMatch(/^otpauth:\/\/totp\/RailTally:ada\?secret=[A-Z2-7]+&issuer=RailTally/);
    expect((await body(t.call('GET', '/api/me/two-step'))).enabled).toBe(false);
    // A half-finished setup never locks anyone out.
    expect((await t.login({})).status).toBe(200);
    expect((await t.call('POST', '/api/me/two-step/confirm', { code: '000000' })).status).toBe(400);
  });

  it('asks for the code after the password, and refuses a wrong one', async () => {
    const t = await withUser();
    const { secret } = await turnOn(t);
    const step = Math.floor(Date.now() / 30_000);
    const missing = await t.login({});
    expect(missing.status).toBe(401);
    expect(missing.body.error).toBe('code_required');
    expect(missing.cookie).toBe('');
    const wrong = await t.login({ code: totpCode(secret, step + 5) });
    expect(wrong.body.error).toBe('invalid_code');
    // The code is only for someone who also knows the password.
    expect((await t.login({ password: 'not the password!', code: totpCode(secret, step) })).body.error).toBe(
      'invalid_credentials',
    );
    const ok = await t.login({ code: totpCode(secret, step + 1) });
    expect(ok.status).toBe(200);
    expect(ok.cookie).toContain('railtally_session');
  });

  it('accepts each code once', async () => {
    const t = await withUser();
    const { secret } = await turnOn(t); // confirming used the current step
    const step = Math.floor(Date.now() / 30_000);
    expect((await t.login({ code: totpCode(secret, step) })).body.error).toBe('invalid_code');
    expect((await t.login({ code: totpCode(secret, step + 1) })).status).toBe(200);
    expect((await t.login({ code: totpCode(secret, step + 1) })).body.error).toBe('invalid_code');
  });

  it('lets a recovery code in once, then burns it', async () => {
    const t = await withUser();
    const { recovery } = await turnOn(t);
    expect(recovery).toHaveLength(10);
    const first = recovery[0] as string;
    expect((await t.login({ code: first.toUpperCase().replace('-', ' ') })).status).toBe(200);
    expect((await t.login({ code: first })).body.error).toBe('invalid_code');
    expect((await body(t.call('GET', '/api/me/two-step'))).recoveryLeft).toBe(9);
  });

  it('blocks guessing after repeated wrong codes', async () => {
    const t = await withUser();
    await turnOn(t);
    for (let i = 0; i < 10; i++) expect((await t.login({ code: '111111' })).status).toBe(401);
    expect((await t.login({ code: '111111' })).status).toBe(429);
  });

  it('turns off with the password, and a temporary password turns it off too', async () => {
    const t = await withUser();
    await turnOn(t);
    expect((await t.call('POST', '/api/me/two-step/disable', { password: 'wrong wrong wrong' })).status).toBe(400);
    expect((await t.call('POST', '/api/me/two-step/disable', { password: PASSWORD })).status).toBe(204);
    expect((await t.login({})).status).toBe(200);

    await turnOn(t);
    // The command line's temporary password is the way back in for someone who lost their phone.
    const printed = await resetPasswordCommand(t.db, 'ada');
    const temporary = /: (\S+)\n/.exec(printed)?.[1] ?? '';
    const back = await t.login({ password: temporary });
    expect(back.status).toBe(200);
    expect((await body(t.call('GET', '/api/me', undefined, back.cookie))).user.mustChangePassword).toBe(true);
    expect(isTwoStepOn(t.db, t.userId)).toBe(false);
  });

  it('emergency administrator recovery clears two-step even after the password was removed', async () => {
    const t = await withUser();
    await turnOn(t);
    t.db.$client.prepare('delete from user_identities').run();
    expect(isTwoStepOn(t.db, t.userId)).toBe(true);
    await giveAdminPasswordCommand(t.db, t.userId, 'ada');
    expect(isTwoStepOn(t.db, t.userId)).toBe(false);
    expect(t.db.$client.prepare('select count(*) as n from user_recovery_codes').get()).toEqual({ n: 0 });
  });

  it('signs out other browsers when it is turned on', async () => {
    const t = await withUser();
    const other = await t.login({});
    await turnOn(t);
    expect((await t.call('GET', '/api/me', undefined, other.cookie)).status).toBe(401);
    expect((await t.call('GET', '/api/me')).status).toBe(200);
  });
});

describe('your signed-in browsers', () => {
  it('lists them, marks this one, signs one out, and signs out the others', async () => {
    const t = await withUser();
    const second = await t.login({});
    const third = await t.login({});
    const list = (await body(t.call('GET', '/api/me/sessions'))).sessions;
    expect(list).toHaveLength(3);
    expect(list.filter((s: { current: boolean }) => s.current)).toHaveLength(1);

    const victim = list.find((s: { current: boolean }) => !s.current);
    expect((await t.call('DELETE', `/api/me/sessions/${victim.id}`)).status).toBe(204);
    expect((await t.call('DELETE', `/api/me/sessions/${victim.id}`)).status).toBe(404);

    const gone = await body(t.call('POST', '/api/me/sessions/sign-out-others'));
    expect(gone.signedOut).toBe(1);
    expect((await t.call('GET', '/api/me')).status).toBe(200);
    for (const s of [second, third]) expect((await t.call('GET', '/api/me', undefined, s.cookie)).status).toBe(401);
    expect(listSessions(t.db, t.userId, null)).toHaveLength(1);
  });

  it("never touches someone else's browsers", async () => {
    const t = await withUser();
    await t.call('POST', '/api/admin/accounts', { username: 'grace', password: 'temporary password' });
    const first = await t.login({ username: 'grace', password: 'temporary password' });
    await t.call(
      'POST',
      '/api/me/password',
      { currentPassword: 'temporary password', newPassword: 'grace picks her own' },
      first.cookie,
    );
    const grace = await t.login({ username: 'grace', password: 'grace picks her own' });
    const graceId = (await body(t.call('GET', '/api/me/sessions', undefined, grace.cookie))).sessions[0].id;
    expect((await t.call('DELETE', `/api/me/sessions/${graceId}`)).status).toBe(404);
  });
});

describe('the Security check', () => {
  const base: SecurityInputs = {
    publicUrl: 'http://railtally.lan:8080',
    modes: ['local'],
    trustedProxies: [],
    headerProxies: [],
    adminsWithoutTwoStep: 0,
    tokensWithoutExpiry: 0,
    openWithoutSignIn: false,
  };
  const ids = (o: Partial<SecurityInputs>) => securityFindings({ ...base, ...o }).map((f) => f.id);

  it('says nothing about a quiet home setup', () => {
    expect(ids({})).toEqual([]);
    expect(ids({ publicUrl: 'http://192.168.1.20:8080' })).toEqual([]);
  });
  it('warns about a public name over plain HTTP', () => {
    expect(ids({ publicUrl: 'http://trains.example.org' })).toContain('plain_http_public');
    expect(ids({ publicUrl: 'https://trains.example.org' })).not.toContain('plain_http_public');
    expect(ids({ publicUrl: 'HTTPS://trains.example.org' })).not.toContain('plain_http_public');
  });
  it('warns more loudly about administrators with no second step on a public name', () => {
    const home = securityFindings({ ...base, adminsWithoutTwoStep: 1 }).find((f) => f.id === 'admin_no_two_step');
    const open = securityFindings({ ...base, publicUrl: 'https://trains.example.org', adminsWithoutTwoStep: 1 }).find(
      (f) => f.id === 'admin_no_two_step',
    );
    expect(home?.level).toBe('info');
    expect(open?.level).toBe('warn');
  });
  it('flags a wide trusted-proxy range and an open password door beside single sign-on', () => {
    expect(ids({ trustedProxies: ['10.0.0.0/8'] })).toContain('proxy_range_wide');
    expect(ids({ headerProxies: ['172.18.0.5'] })).not.toContain('proxy_range_wide');
    expect(ids({ modes: ['local', 'oidc'] })).toContain('password_and_sso');
    expect(ids({ modes: ['oidc'] })).not.toContain('password_and_sso');
  });
  it('counts tokens that never expire', () => {
    expect(securityFindings({ ...base, tokensWithoutExpiry: 2 })).toContainEqual({
      id: 'tokens_no_expiry',
      level: 'info',
      count: 2,
    });
  });
  it('flags opening the install to the network without a sign-in', () => {
    expect(ids({ openWithoutSignIn: true })).toContain('open_without_sign_in');
    const open = securityFindings({ ...base, publicUrl: 'https://trains.example.org', openWithoutSignIn: true });
    expect(open.find((f) => f.id === 'open_without_sign_in')?.level).toBe('warn');
  });
  it('reports network access without a sign-in only while its account is active', async () => {
    const t = await withUser();
    const found = async () =>
      ((await body(t.call('GET', '/api/admin/security-check'))).findings as { id: string }[]).map((f) => f.id);
    expect(await found()).not.toContain('open_without_sign_in');
    setInstallSetting(t.db, 'signin.open_as', { userId: t.userId, scope: 'network' });
    expect(await found()).toContain('open_without_sign_in');
    // An account that no longer exists (or is disabled) can't be opened as: nothing to report.
    setInstallSetting(t.db, 'signin.open_as', { userId: 'gone', scope: 'network' });
    expect(await found()).not.toContain('open_without_sign_in');
  });
  it('is served to administrators only', async () => {
    const t = await withUser();
    const res = await body(t.call('GET', '/api/admin/security-check'));
    expect(Array.isArray(res.findings)).toBe(true);
    expect((await t.call('GET', '/api/admin/security-check', undefined, '')).status).toBe(401);
  });
});
