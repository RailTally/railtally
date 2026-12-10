import { describe, expect, it } from 'vitest';
import { normalizeUsername } from '../src/auth/accounts.ts';
import { FailureLimiter } from '../src/auth/limiter.ts';
import { hashPassword, verifyPassword } from '../src/auth/passwords.ts';
import { PendingStore } from '../src/auth/pending.ts';
import { clientAddress, proxyMatcher } from '../src/auth/proxies.ts';
import { safeReturnTo } from '../src/auth/routes.ts';
import { ConfigError, isIpOrCidr, loadConfig } from '../src/config.ts';

describe('passwords', () => {
  it('hash to a PHC argon2id string and verify', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/);
    expect(await verifyPassword('correct horse battery staple', hash)).toBe(true);
    expect(await verifyPassword('correct horse battery stapler', hash)).toBe(false);
  });

  it('use a fresh salt every time', async () => {
    expect(await hashPassword('same')).not.toBe(await hashPassword('same'));
  });

  it('reject malformed stored hashes instead of throwing', async () => {
    expect(await verifyPassword('x', 'plaintext')).toBe(false);
    expect(await verifyPassword('x', '$2b$10$bcrypthashlookalike')).toBe(false);
  });
});

describe('usernames', () => {
  it('are trimmed, lowercased and limited to safe characters', () => {
    expect(normalizeUsername('  Ada.Lovelace ')).toBe('ada.lovelace');
    expect(normalizeUsername('someone@example.com')).toBe('someone@example.com');
    expect(normalizeUsername('')).toBeNull();
    expect(normalizeUsername('has space')).toBeNull();
    expect(normalizeUsername('-leadingdash')).toBeNull();
  });
});

describe('proxyMatcher', () => {
  const trusts = proxyMatcher(['198.51.100.10', '10.0.0.0/8', 'fd00::/8']);

  it('matches single IPs, CIDR ranges and IPv6', () => {
    expect(trusts('198.51.100.10')).toBe(true);
    expect(trusts('10.20.30.40')).toBe(true);
    expect(trusts('fd12::1')).toBe(true);
  });

  it('understands IPv4 seen through an IPv6 socket', () => {
    expect(trusts('::ffff:198.51.100.10')).toBe(true);
  });

  it('rejects everything else', () => {
    expect(trusts('198.51.100.11')).toBe(false);
    expect(trusts('203.0.113.9')).toBe(false);
    expect(trusts(undefined)).toBe(false);
    expect(trusts('not-an-ip')).toBe(false);
    expect(proxyMatcher([])('127.0.0.1')).toBe(false);
  });
});

describe('clientAddress', () => {
  const trusts = proxyMatcher(['10.0.0.5', '10.0.1.0/24']);

  it('uses the peer when it is not a trusted proxy, ignoring any forwarded header', () => {
    expect(clientAddress('203.0.113.9', '1.2.3.4', trusts)).toBe('203.0.113.9');
    expect(clientAddress('::ffff:203.0.113.9', undefined, trusts)).toBe('203.0.113.9');
  });

  it('takes the rightmost address that is not one of our proxies', () => {
    expect(clientAddress('10.0.0.5', '198.51.100.7', trusts)).toBe('198.51.100.7');
    // The client made up the first entry; the proxy appended the real one.
    expect(clientAddress('10.0.0.5', '1.1.1.1, 198.51.100.7', trusts)).toBe('198.51.100.7');
    // Two proxies in a row.
    expect(clientAddress('10.0.0.5', '198.51.100.7, 10.0.1.20', trusts)).toBe('198.51.100.7');
  });

  it('falls back to the proxy when the header is missing or garbage', () => {
    expect(clientAddress('10.0.0.5', undefined, trusts)).toBe('10.0.0.5');
    expect(clientAddress('10.0.0.5', 'not-an-ip', trusts)).toBe('10.0.0.5');
    expect(clientAddress('10.0.0.5', '10.0.1.20', trusts)).toBe('10.0.1.20');
  });
});

describe('FailureLimiter', () => {
  it('blocks a key after too many failures and forgets them after the window', () => {
    let now = 0;
    const limiter = new FailureLimiter(3, 1000, () => now);
    limiter.fail('ip:1');
    limiter.fail('ip:1');
    expect(limiter.isBlocked('ip:1')).toBe(false);
    limiter.fail('ip:1');
    expect(limiter.isBlocked('ip:1')).toBe(true);
    expect(limiter.isBlocked('ip:2')).toBe(false);
    now = 1001;
    expect(limiter.isBlocked('ip:1')).toBe(false);
  });

  it('forgets expired keys when it fills up, and keeps a fresh lockout (L2 review E5)', () => {
    let now = 0;
    const limiter = new FailureLimiter(3, 1000, () => now);
    for (let i = 0; i < 10_000; i++) limiter.fail(`ip:old-${i}`);
    now = 2000; // all of those have expired
    for (let i = 0; i < 3; i++) limiter.fail('ip:attacker');
    limiter.fail('ip:one-more');
    expect(limiter.size).toBeLessThanOrEqual(2);
    expect(limiter.isBlocked('ip:attacker')).toBe(true);
  });

  it('blocks when any of several keys is over the limit', () => {
    const limiter = new FailureLimiter(1);
    limiter.fail('user:ada');
    expect(limiter.isBlocked('ip:fresh', 'user:ada')).toBe(true);
    limiter.reset('user:ada');
    expect(limiter.isBlocked('ip:fresh', 'user:ada')).toBe(false);
  });
});

describe('PendingStore', () => {
  it('hands each value out once and expires them', () => {
    let now = 0;
    const store = new PendingStore<string>(100, () => now);
    const a = store.put('a');
    expect(store.peek(a)).toBe('a');
    expect(store.take(a)).toBe('a');
    expect(store.take(a)).toBeNull();
    const b = store.put('b');
    now = 101;
    expect(store.take(b)).toBeNull();
    expect(store.take(undefined)).toBeNull();
  });
});

describe('safeReturnTo', () => {
  it('keeps same-site paths and drops everything else', () => {
    expect(safeReturnTo('/items?status=owned')).toBe('/items?status=owned');
    expect(safeReturnTo(undefined)).toBe('/');
    expect(safeReturnTo('https://evil.example')).toBe('/');
    expect(safeReturnTo('//evil.example')).toBe('/');
    expect(safeReturnTo('/\\evil.example')).toBe('/');
    expect(safeReturnTo('javascript:alert(1)')).toBe('/');
    // Browsers strip tabs and line breaks, which would turn these into //evil.example.
    expect(safeReturnTo('/\t/evil.example')).toBe('/');
    expect(safeReturnTo('/\n/evil.example')).toBe('/');
    expect(safeReturnTo('/ /evil.example')).toBe('/');
    expect(safeReturnTo('/a\\b')).toBe('/');
    expect(safeReturnTo(`/${'a'.repeat(2001)}`)).toBe('/');
    expect(safeReturnTo('/c/abc/items/new?x=1#top')).toBe('/c/abc/items/new?x=1#top');
  });
});

describe('login configuration', () => {
  it('defaults to local passwords on localhost', () => {
    const { auth } = loadConfig({});
    expect(auth).toEqual({
      modes: ['local'],
      publicUrl: 'http://localhost:8080',
      sessionDays: 30,
      trustedProxies: [],
      trustedHeader: null,
      oidc: [],
      // Nothing set: the Sign-in screen decides (data-model §13 2026-12-10).
      fromEnv: { methods: false, sessionDays: false },
    });
  });

  it('marks what environment variables decide, so the Sign-in screen shows it locked', () => {
    expect(loadConfig({ RAILTALLY_AUTH_MODES: 'local' }).auth.fromEnv).toEqual({ methods: true, sessionDays: false });
    expect(loadConfig({ RAILTALLY_SESSION_DAYS: '7' }).auth.fromEnv).toEqual({ methods: false, sessionDays: true });
    // Any single sign-on variable with a value hands sign-in methods to the environment; an empty one doesn't.
    expect(loadConfig({ RAILTALLY_OIDC_NAME: 'Home' }).auth.fromEnv?.methods).toBe(true);
    expect(loadConfig({ RAILTALLY_OIDC_NAME: ' ' }).auth.fromEnv?.methods).toBe(false);
  });

  it('reads trusted proxies without header login (for rate limits behind a proxy)', () => {
    expect(loadConfig({ RAILTALLY_TRUSTED_PROXIES: '10.0.0.5, 10.0.1.0/24' }).auth.trustedProxies).toEqual([
      '10.0.0.5',
      '10.0.1.0/24',
    ]);
    expect(() => loadConfig({ RAILTALLY_TRUSTED_PROXIES: 'proxy.local' })).toThrow(/not an IP or CIDR/);
  });

  it('requires trusted proxies for header login', () => {
    expect(() => loadConfig({ RAILTALLY_AUTH_MODES: 'trusted_header' })).toThrow(
      /RAILTALLY_TRUSTED_PROXIES is required/,
    );
    expect(() =>
      loadConfig({ RAILTALLY_AUTH_MODES: 'trusted_header', RAILTALLY_TRUSTED_PROXIES: '198.51.100.10, bogus' }),
    ).toThrow(/"bogus" is not an IP or CIDR/);
    const { auth } = loadConfig({
      RAILTALLY_AUTH_MODES: 'trusted_header,local',
      RAILTALLY_TRUSTED_PROXIES: '198.51.100.10, 10.0.0.0/8',
    });
    expect(auth.modes).toEqual(['trusted_header', 'local']);
    expect(auth.trustedHeader).toMatchObject({ proxies: ['198.51.100.10', '10.0.0.0/8'], userHeader: 'Remote-User' });
  });

  it('lists every missing OIDC setting at once', () => {
    try {
      loadConfig({ RAILTALLY_AUTH_MODES: 'oidc' });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      const msg = (err as Error).message;
      for (const v of ['RAILTALLY_OIDC_ISSUER', 'RAILTALLY_OIDC_CLIENT_ID', 'RAILTALLY_PUBLIC_URL']) {
        expect(msg).toContain(v);
      }
    }
  });

  it('accepts a complete OIDC setup and trims the public URL', () => {
    const { auth } = loadConfig({
      RAILTALLY_AUTH_MODES: 'oidc,local',
      RAILTALLY_PUBLIC_URL: 'https://railtally.example.com/',
      RAILTALLY_OIDC_ISSUER: 'https://auth.example.com',
      RAILTALLY_OIDC_CLIENT_ID: 'railtally',
      RAILTALLY_OIDC_CLIENT_SECRET: 's3cret',
    });
    expect(auth.publicUrl).toBe('https://railtally.example.com');
    expect(auth.oidc).toMatchObject([
      { id: 'default', issuer: 'https://auth.example.com', tokenAuth: 'client_secret_basic' },
    ]);
  });

  it('allows a public client without a secret, but not a secret method without one', () => {
    const base = {
      RAILTALLY_AUTH_MODES: 'oidc',
      RAILTALLY_PUBLIC_URL: 'https://railtally.example.com',
      RAILTALLY_OIDC_ISSUER: 'https://id.example.com',
      RAILTALLY_OIDC_CLIENT_ID: 'railtally',
    };
    expect(loadConfig(base).auth.oidc).toMatchObject([{ tokenAuth: 'none', clientSecret: '' }]);
    expect(loadConfig({ ...base, RAILTALLY_OIDC_TOKEN_AUTH: 'none' }).auth.oidc[0]?.tokenAuth).toBe('none');
    expect(() => loadConfig({ ...base, RAILTALLY_OIDC_TOKEN_AUTH: 'client_secret_post' })).toThrow(
      /RAILTALLY_OIDC_CLIENT_SECRET \(or _FILE\) is required with RAILTALLY_OIDC_TOKEN_AUTH=client_secret_post/,
    );
  });

  it('rejects unknown modes and scopes without openid', () => {
    expect(() => loadConfig({ RAILTALLY_AUTH_MODES: 'ldap' })).toThrow(/unknown mode "ldap"/);
    expect(() =>
      loadConfig({
        RAILTALLY_AUTH_MODES: 'oidc',
        RAILTALLY_PUBLIC_URL: 'https://r.example',
        RAILTALLY_OIDC_ISSUER: 'https://a.example',
        RAILTALLY_OIDC_CLIENT_ID: 'x',
        RAILTALLY_OIDC_CLIENT_SECRET: 'y',
        RAILTALLY_OIDC_SCOPES: 'profile email',
      }),
    ).toThrow(/must include "openid"/);
  });

  it('validates IPs and CIDRs', () => {
    expect(isIpOrCidr('192.168.1.1')).toBe(true);
    expect(isIpOrCidr('192.168.0.0/16')).toBe(true);
    expect(isIpOrCidr('::1')).toBe(true);
    expect(isIpOrCidr('fd00::/8')).toBe(true);
    expect(isIpOrCidr('192.168.0.0/33')).toBe(false);
    expect(isIpOrCidr('example.com')).toBe(false);
    expect(isIpOrCidr('1.2.3.4/8/9')).toBe(false);
  });
});
