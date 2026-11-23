// Login routes and the middleware that decides who is making each request.
//
// Who you are, in order:
//   1. Trusted header (only from a configured proxy IP; the header is ignored otherwise)
//   2. Session cookie (local password or OIDC login)
//
// API tokens for MCP/scripts come in roadmap step 0.11.

import type { Db } from '@railtally/db';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { AUTH_MODES, type AuthConfig } from '../config.ts';
import type { Logger } from '../logger.ts';
import {
  type AuthUser,
  createInitialSetup,
  createSession,
  deleteSession,
  type ExternalIdentity,
  findUserByIdentity,
  normalizeUsername,
  recordLogin,
  SetupAlreadyDoneError,
  userCount,
  userForSession,
} from './accounts.ts';
import { FailureLimiter } from './limiter.ts';
import type { OidcFlow, OidcProvider } from './oidc.ts';
import {
  burnPasswordCheck,
  hashPassword,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  verifyPassword,
} from './passwords.ts';
import { PendingStore } from './pending.ts';
import { proxyMatcher } from './proxies.ts';
import { safeEqual } from './tokens.ts';

/** The one-time first-run token. Printed to the log at startup while no user exists. */
export interface SetupState {
  token: string | null;
}

export interface AuthDeps {
  config: AuthConfig;
  getDb: () => Db | null;
  remoteAddress: (c: Context) => string | undefined;
  setup: SetupState;
  oidc: OidcProvider | null;
  log: Logger;
  limiter?: FailureLimiter;
}

export type AuthEnv = {
  Variables: {
    user: AuthUser | null;
    /** A trusted-header identity with no account yet (only meaningful during first-run setup). */
    headerIdentity: ExternalIdentity | null;
  };
};

/** Only same-site paths, so a crafted link can't bounce a fresh login to another site. */
export function safeReturnTo(value: string | undefined): string {
  return value && /^\/(?![/\\])/.test(value) ? value : '/';
}

const LoginBody = z.object({
  username: z.string().max(200),
  password: z.string().max(MAX_PASSWORD_LENGTH),
});

const SetupBody = z.object({
  setupToken: z.string().max(200),
  method: z.enum(AUTH_MODES),
  displayName: z.string().trim().min(1).max(100).optional(),
  email: z.email().max(320).optional(),
  collectionName: z.string().trim().min(1).max(100),
  baseCurrency: z.string().regex(/^[A-Z]{3}$/, 'use a 3-letter ISO currency code, e.g. USD'),
  username: z.string().max(200).optional(),
  password: z.string().max(MAX_PASSWORD_LENGTH).optional(),
});

export function createAuth(deps: AuthDeps) {
  const { config, log } = deps;
  const limiter = deps.limiter ?? new FailureLimiter();
  const flows = new PendingStore<OidcFlow>();
  const pendingSetups = new PendingStore<ExternalIdentity>();
  const trustsPeer = proxyMatcher(config.trustedHeader?.proxies ?? []);

  const secure = config.publicUrl.startsWith('https://');
  const cookieName = (base: string) => (secure ? `__Host-${base}` : base);
  const SESSION = cookieName('railtally_session');
  const FLOW = cookieName('railtally_oidc');
  const PENDING = cookieName('railtally_setup');
  const cookieOpts = { httpOnly: true, secure, sameSite: 'Lax', path: '/' } as const;

  const startSession = (c: Context, db: Db, user: AuthUser, method: 'local' | 'oidc') => {
    const token = createSession(db, {
      userId: user.id,
      method,
      userAgent: c.req.header('user-agent') ?? null,
      days: config.sessionDays,
    });
    recordLogin(db, user.id);
    setCookie(c, SESSION, token, { ...cookieOpts, maxAge: config.sessionDays * 24 * 60 * 60 });
  };

  /** Runs on every request: fills c.var.user (and headerIdentity). Never rejects by itself. */
  const identify: MiddlewareHandler<AuthEnv> = async (c, next) => {
    c.set('user', null);
    c.set('headerIdentity', null);
    const db = deps.getDb();
    const th = config.trustedHeader;
    if (db && th && trustsPeer(deps.remoteAddress(c))) {
      const subject = c.req.header(th.userHeader)?.trim();
      if (subject) {
        const found = findUserByIdentity(db, 'trusted_header', '', subject);
        if (found) c.set('user', found.user);
        else {
          c.set('headerIdentity', {
            provider: 'trusted_header',
            issuer: '',
            subject,
            displayName: c.req.header(th.nameHeader)?.trim() || null,
            email: c.req.header(th.emailHeader)?.trim() || null,
          });
        }
        return next(); // the proxy's word is final; no cookie fallback
      }
    }
    const token = getCookie(c, SESSION);
    if (db && token) c.set('user', userForSession(db, token, config.sessionDays));
    return next();
  };

  /** Rejects requests without a user. */
  const requireUser: MiddlewareHandler<AuthEnv> = async (c, next) => {
    if (c.get('user')) return next();
    if (c.get('headerIdentity')) return c.json({ error: 'not_invited' }, 403);
    return c.json({ error: 'unauthenticated' }, 401);
  };

  const routes = new Hono<AuthEnv>();

  routes.get('/api/auth/status', (c) => {
    const db = deps.getDb();
    if (!db) return c.json({ error: 'starting' }, 503);
    const setupRequired = userCount(db) === 0;
    const pending = setupRequired ? (pendingSetups.peek(getCookie(c, PENDING)) ?? c.get('headerIdentity')) : null;
    return c.json({
      setupRequired,
      modes: config.modes,
      oidc: deps.oidc ? { name: deps.oidc.displayName, loginUrl: '/auth/oidc/login' } : null,
      user: c.get('user'),
      pendingIdentity: pending
        ? { provider: pending.provider, displayName: pending.displayName, email: pending.email }
        : null,
    });
  });

  routes.post('/api/setup', async (c) => {
    const db = deps.getDb();
    if (!db) return c.json({ error: 'starting' }, 503);
    if (userCount(db) > 0) return c.json({ error: 'setup_already_done' }, 409);

    const parsed = SetupBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', details: z.flattenError(parsed.error) }, 400);
    const body = parsed.data;

    const ipKey = `setup-ip:${deps.remoteAddress(c) ?? 'unknown'}`;
    if (limiter.isBlocked(ipKey)) return c.json({ error: 'too_many_attempts' }, 429);
    if (!deps.setup.token || !safeEqual(body.setupToken, deps.setup.token)) {
      limiter.fail(ipKey);
      return c.json({ error: 'invalid_setup_token' }, 403);
    }
    if (!config.modes.includes(body.method)) return c.json({ error: 'method_not_enabled' }, 400);

    let identity: { provider: typeof body.method; issuer: string; subject: string; passwordHash: string | null };
    let displayName = body.displayName;
    let email = body.email ?? null;

    if (body.method === 'local') {
      const username = normalizeUsername(body.username ?? '');
      if (!username) return c.json({ error: 'invalid_username' }, 400);
      if ((body.password ?? '').length < MIN_PASSWORD_LENGTH) {
        return c.json({ error: 'weak_password', minLength: MIN_PASSWORD_LENGTH }, 400);
      }
      identity = {
        provider: 'local',
        issuer: '',
        subject: username,
        passwordHash: await hashPassword(body.password ?? ''),
      };
      displayName ??= username;
    } else {
      const ext = body.method === 'oidc' ? pendingSetups.take(getCookie(c, PENDING)) : c.get('headerIdentity');
      if (!ext || ext.provider !== body.method) {
        return c.json({ error: body.method === 'oidc' ? 'no_oidc_identity' : 'no_header_identity' }, 400);
      }
      identity = { provider: ext.provider, issuer: ext.issuer, subject: ext.subject, passwordHash: null };
      displayName ??= ext.displayName ?? ext.subject;
      email ??= ext.email;
    }

    let result: ReturnType<typeof createInitialSetup>;
    try {
      result = createInitialSetup(db, {
        displayName,
        email,
        collectionName: body.collectionName,
        baseCurrency: body.baseCurrency,
        identity,
      });
    } catch (err) {
      if (err instanceof SetupAlreadyDoneError) return c.json({ error: 'setup_already_done' }, 409);
      throw err;
    }
    deps.setup.token = null;
    deleteCookie(c, PENDING, cookieOpts);
    if (identity.provider === 'local' || identity.provider === 'oidc')
      startSession(c, db, result.user, identity.provider);
    log.info(`First-run setup complete: admin "${result.user.displayName}" via ${identity.provider}`);
    return c.json(result, 201);
  });

  routes.post('/api/auth/login', async (c) => {
    if (!config.modes.includes('local')) return c.json({ error: 'not_found' }, 404);
    const db = deps.getDb();
    if (!db) return c.json({ error: 'starting' }, 503);
    const parsed = LoginBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_credentials' }, 401);

    const username = normalizeUsername(parsed.data.username) ?? parsed.data.username.toLowerCase();
    const keys = [`login-ip:${deps.remoteAddress(c) ?? 'unknown'}`, `login-user:${username}`];
    if (limiter.isBlocked(...keys)) {
      c.header('Retry-After', '900');
      return c.json({ error: 'too_many_attempts' }, 429);
    }

    const found = findUserByIdentity(db, 'local', '', username);
    const ok = found?.passwordHash
      ? await verifyPassword(parsed.data.password, found.passwordHash)
      : await burnPasswordCheck(parsed.data.password);
    if (!ok || !found) {
      limiter.fail(...keys);
      return c.json({ error: 'invalid_credentials' }, 401);
    }
    limiter.reset(...keys);
    startSession(c, db, found.user, 'local');
    return c.json({ user: found.user });
  });

  routes.post('/api/auth/logout', (c) => {
    const db = deps.getDb();
    const token = getCookie(c, SESSION);
    if (db && token) deleteSession(db, token);
    deleteCookie(c, SESSION, cookieOpts);
    return c.body(null, 204);
  });

  routes.get('/api/me', requireUser, (c) => c.json({ user: c.get('user') }));

  routes.get('/auth/oidc/login', async (c) => {
    if (!deps.oidc) return c.json({ error: 'not_found' }, 404);
    try {
      const { redirectTo, flow } = await deps.oidc.begin(safeReturnTo(c.req.query('returnTo')));
      setCookie(c, FLOW, flows.put(flow), { ...cookieOpts, maxAge: 10 * 60 });
      return c.redirect(redirectTo, 302);
    } catch (err) {
      log.error('OIDC login could not start (is the identity provider reachable?)', err);
      return c.json({ error: 'oidc_unavailable' }, 502);
    }
  });

  routes.get('/auth/oidc/callback', async (c) => {
    if (!deps.oidc) return c.json({ error: 'not_found' }, 404);
    const flow = flows.take(getCookie(c, FLOW));
    deleteCookie(c, FLOW, cookieOpts);
    if (!flow) return c.json({ error: 'login_expired' }, 400);

    // Rebuild the URL as the browser saw it (we may be behind a proxy).
    const callbackUrl = new URL(`${config.publicUrl}/auth/oidc/callback${new URL(c.req.url).search}`);
    let claims: Awaited<ReturnType<OidcProvider['complete']>>;
    try {
      claims = await deps.oidc.complete(callbackUrl, flow);
    } catch (err) {
      log.error('OIDC login failed', err);
      return c.json({ error: 'oidc_failed' }, 401);
    }

    const db = deps.getDb();
    if (!db) return c.json({ error: 'starting' }, 503);
    const found = findUserByIdentity(db, 'oidc', claims.issuer, claims.subject);
    if (found) {
      startSession(c, db, found.user, 'oidc');
      return c.redirect(flow.returnTo, 302);
    }
    if (userCount(db) === 0) {
      const id = pendingSetups.put({
        provider: 'oidc',
        issuer: claims.issuer,
        subject: claims.subject,
        displayName: claims.name,
        email: claims.email,
      });
      setCookie(c, PENDING, id, { ...cookieOpts, maxAge: 10 * 60 });
      return c.redirect('/setup', 302);
    }
    log.info(`OIDC login refused: ${claims.subject} at ${claims.issuer} has no RailTally account`);
    return c.json({ error: 'not_invited' }, 403);
  });

  return { identify, requireUser, routes };
}
