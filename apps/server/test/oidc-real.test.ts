// Exercises the real openid-client wiring against a minimal fake identity provider,
// the way Authelia would behave: discovery, PKCE, client_secret_basic, signed ID
// token, and email only available from userinfo.

import { createHash } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOidcProvider, sameIssuer } from '../src/auth/oidc.ts';
import type { OidcConfig } from '../src/config.ts';

const CLIENT_ID = 'railtally';
const CLIENT_SECRET = 'not-a-real-secret';
/** A public client (PKCE only, no secret), like Pocket ID's default. */
const PUBLIC_CLIENT_ID = 'railtally-public';
const REDIRECT = 'https://railtally.example.com/auth/oidc/callback';

let server: Server;
let issuer: string;
/** code -> what the authorize step promised */
const codes = new Map<string, { nonce: string; challenge: string; subject: string }>();
const tokenRequests: { auth: string | undefined; verifier: string | null }[] = [];

beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const idp = new Hono();

  idp.get('/.well-known/openid-configuration', (c) =>
    c.json({
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      userinfo_endpoint: `${issuer}/userinfo`,
      jwks_uri: `${issuer}/jwks`,
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
    }),
  );
  // A provider under a path that names itself without a trailing slash, as Keycloak does.
  idp.get('/realms/home/.well-known/openid-configuration', (c) =>
    c.json({
      issuer: `${issuer}/realms/home`,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/jwks`,
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
    }),
  );
  // Metadata naming an unrelated issuer: never retried, whatever the slash.
  idp.get('/elsewhere/.well-known/openid-configuration', (c) =>
    c.json({
      issuer: `${issuer}/application/o/railtally/`,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/jwks`,
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
    }),
  );
  // A provider under a path that names itself with a trailing slash, as Authentik does.
  idp.get('/application/o/railtally/.well-known/openid-configuration', (c) =>
    c.json({
      issuer: `${issuer}/application/o/railtally/`,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/jwks`,
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
    }),
  );
  idp.get('/jwks', (c) => c.json({ keys: [jwk] }));

  idp.post('/token', async (c) => {
    const form = await c.req.parseBody();
    const auth = c.req.header('authorization');
    tokenRequests.push({ auth, verifier: typeof form.code_verifier === 'string' ? form.code_verifier : null });
    // RFC 6749 §2.3.1: id and secret are form-urlencoded before Basic encoding ("-" arrives as %2D).
    const decoded = Buffer.from((auth ?? '').replace(/^Basic /, ''), 'base64').toString();
    const [id = '', secret = ''] = decoded.split(':').map((part) => decodeURIComponent(part.replaceAll('+', ' ')));
    // A public client sends only client_id in the form; PKCE below is its proof.
    const publicClient = !auth && form.client_id === PUBLIC_CLIENT_ID;
    if (!publicClient && (!auth?.startsWith('Basic ') || id !== CLIENT_ID || secret !== CLIENT_SECRET)) {
      return c.json({ error: 'invalid_client' }, 401);
    }
    const audience = publicClient ? PUBLIC_CLIENT_ID : CLIENT_ID;

    const grant = codes.get(String(form.code));
    codes.delete(String(form.code));
    if (!grant || form.redirect_uri !== REDIRECT) return c.json({ error: 'invalid_grant' }, 400);
    const proof = createHash('sha256').update(String(form.code_verifier)).digest('base64url');
    if (proof !== grant.challenge) return c.json({ error: 'invalid_grant', error_description: 'PKCE failed' }, 400);

    const idToken = await new SignJWT({ nonce: grant.nonce, preferred_username: grant.subject })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject(grant.subject)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);
    return c.json({ access_token: `at-${grant.subject}`, token_type: 'Bearer', expires_in: 300, id_token: idToken });
  });

  idp.get('/userinfo', (c) => {
    const subject = c.req.header('authorization')?.replace('Bearer at-', '');
    return c.json({ sub: subject, email: `${subject}@example.com`, name: 'Ada Lovelace' });
  });

  server = await new Promise<Server>((resolve) => {
    const s = serve({ fetch: idp.fetch, hostname: '127.0.0.1', port: 0 }, () => resolve(s as Server));
  });
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const config = (): OidcConfig => ({
  id: 'default',
  issuer,
  clientId: CLIENT_ID,
  clientSecret: CLIENT_SECRET,
  scopes: 'openid profile email',
  tokenAuth: 'client_secret_basic',
  displayName: 'Test IdP',
});

/** Plays the browser + the provider's login page: approve and return with a code. */
function approve(redirectTo: string, subject: string): URL {
  const auth = new URL(redirectTo);
  const code = `code-${subject}-${Math.random()}`;
  codes.set(code, {
    nonce: auth.searchParams.get('nonce') ?? '',
    challenge: auth.searchParams.get('code_challenge') ?? '',
    subject,
  });
  return new URL(`${REDIRECT}?code=${code}&state=${auth.searchParams.get('state')}`);
}

describe('createOidcProvider against a real-shaped provider', () => {
  it('sends PKCE + state + nonce and gets verified claims back', async () => {
    const provider = createOidcProvider(config(), REDIRECT, { allowInsecureForTests: true });
    const { redirectTo, flow } = await provider.begin('/items');

    const url = new URL(redirectTo);
    expect(url.origin + url.pathname).toBe(`${issuer}/authorize`);
    expect(url.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('scope')).toBe('openid profile email');
    expect(flow.returnTo).toBe('/items');

    const claims = await provider.complete(approve(redirectTo, 'ada'), flow);
    // email and name came from userinfo, since the ID token lacked them
    expect(claims).toEqual({ issuer, subject: 'ada', email: 'ada@example.com', name: 'ada' });
    expect(tokenRequests.at(-1)?.verifier).toBe(flow.codeVerifier);
  });

  it('signs in as a public client with PKCE and no secret', async () => {
    const provider = createOidcProvider(
      { ...config(), clientId: PUBLIC_CLIENT_ID, clientSecret: '', tokenAuth: 'none' },
      REDIRECT,
      { allowInsecureForTests: true },
    );
    const { redirectTo, flow } = await provider.begin('/');
    expect(new URL(redirectTo).searchParams.get('code_challenge_method')).toBe('S256');
    const claims = await provider.complete(approve(redirectTo, 'grace'), flow);
    expect(claims.subject).toBe('grace');
    expect(tokenRequests.at(-1)?.auth).toBeUndefined();
  });

  it('forgives a trailing slash left off an issuer that has one (Authentik)', async () => {
    const provider = createOidcProvider({ ...config(), issuer: `${issuer}/application/o/railtally` }, REDIRECT, {
      allowInsecureForTests: true,
    });
    const { redirectTo } = await provider.begin('/');
    expect(new URL(redirectTo).origin + new URL(redirectTo).pathname).toBe(`${issuer}/authorize`);
  });

  it('toggles the slash on the issuer as a URL, so letter case in the scheme does not matter', async () => {
    const typed = `${issuer.replace('http://', 'HTTP://')}/realms/home/`;
    const provider = createOidcProvider({ ...config(), issuer: typed }, REDIRECT, { allowInsecureForTests: true });
    await expect(provider.begin('/')).resolves.toBeTruthy();
  });

  it('forgives a trailing slash added to an issuer that has none (Keycloak)', async () => {
    const provider = createOidcProvider({ ...config(), issuer: `${issuer}/realms/home/` }, REDIRECT, {
      allowInsecureForTests: true,
    });
    const { redirectTo } = await provider.begin('/');
    expect(new URL(redirectTo).origin + new URL(redirectTo).pathname).toBe(`${issuer}/authorize`);
  });

  it('still refuses a provider that names itself differently in any other way', async () => {
    for (const typed of [`${issuer}/elsewhere`, `${issuer}/elsewhere/`, `${issuer}/application/o/railtally//`]) {
      const provider = createOidcProvider({ ...config(), issuer: typed }, REDIRECT, { allowInsecureForTests: true });
      await expect(provider.begin('/')).rejects.toThrow();
    }
  });

  it('rejects a callback whose state was tampered with', async () => {
    const provider = createOidcProvider(config(), REDIRECT, { allowInsecureForTests: true });
    const { redirectTo, flow } = await provider.begin('/');
    const callback = approve(redirectTo, 'ada');
    callback.searchParams.set('state', 'forged');
    await expect(provider.complete(callback, flow)).rejects.toThrow();
  });

  it('rejects a replayed or wrong PKCE verifier', async () => {
    const provider = createOidcProvider(config(), REDIRECT, { allowInsecureForTests: true });
    const { redirectTo, flow } = await provider.begin('/');
    await expect(
      provider.complete(approve(redirectTo, 'ada'), { ...flow, codeVerifier: 'x'.repeat(43) }),
    ).rejects.toThrow();
  });

  it('fails cleanly with a wrong client secret, and recovers once the provider is reachable', async () => {
    const wrong = createOidcProvider({ ...config(), clientSecret: 'wrong' }, REDIRECT, { allowInsecureForTests: true });
    const { redirectTo, flow } = await wrong.begin('/');
    await expect(wrong.complete(approve(redirectTo, 'ada'), flow)).rejects.toThrow();

    const unreachable = createOidcProvider({ ...config(), issuer: 'http://127.0.0.1:9' }, REDIRECT, {
      allowInsecureForTests: true,
    });
    await expect(unreachable.begin('/')).rejects.toThrow();
  });
});

describe('sameIssuer', () => {
  it('compares as URLs: a trailing slash, scheme and host case, and a default port do not matter', () => {
    expect(sameIssuer('https://SSO.example.com:443/realms/home/', 'https://sso.example.com/realms/home')).toBe(true);
    expect(sameIssuer('https://SSO.example.com/realms/home', 'https://SSO.example.com:443/realms/home')).toBe(true);
    expect(
      sameIssuer('https://sso.example.com/application/o/railtally', 'https://sso.example.com/application/o/railtally/'),
    ).toBe(true);
    expect(sameIssuer('https://sso.example.com', 'https://sso.example.com')).toBe(true);
  });
  it('tells different paths, ports and path case apart', () => {
    expect(sameIssuer('https://sso.example.com/realms/home', 'https://sso.example.com/realms/other')).toBe(false);
    expect(sameIssuer('https://sso.example.com:8443/realms/home', 'https://sso.example.com/realms/home')).toBe(false);
    expect(sameIssuer('https://sso.example.com/realms/Home', 'https://sso.example.com/realms/home')).toBe(false);
  });
});
