// Login routes and the middleware that decides who is making each request.
//
// Who you are, in order:
//   1. API token (`Authorization: Bearer rt_…`), for MCP clients and scripts.
//      An invalid token is a 401, never a silent fallback to the cookie.
//   2. Trusted header (only from a configured proxy IP; the header is ignored otherwise)
//   3. Session cookie (local password or OIDC login)
//
// An account can have several sign-in methods (a password, one or more single sign-on
// providers, the proxy header). People link more in Settings → Account by signing in with
// the new one while signed in (decided 2026-11-29); never matched up by email address.

import { isIP } from 'node:net';
import {
  createCollection,
  getInstallSetting,
  getPreferences,
  messageText,
  setInstallSetting,
  updatePreferences,
  updateSettings,
  writeAudit,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { INVITE_ROLES, REGION_KEYS, type RegionKey, type TokenScope, UNIT_SYSTEMS } from '@railtally/shared';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { AUTH_MODES, type AuthConfig } from '../config.ts';
import type { Demo } from '../demo-sandboxes.ts';
import type { Logger } from '../logger.ts';
import { say } from '../say.ts';
import {
  AccountExistsError,
  AccountRuleError,
  type AuthUser,
  activeUser,
  addSignInMethod,
  createAccount,
  createInitialSetup,
  createSession,
  deleteSession,
  type ExternalIdentity,
  findUserByIdentity,
  listAllAccounts,
  listSessions,
  listSignInMethods,
  localUsername,
  normalizeUsername,
  passwordHashOf,
  recordLogin,
  removeSignInMethod,
  revokeSession,
  SetupAlreadyDoneError,
  type SignInMethodRow,
  setInstanceAdmin,
  setPassword,
  setupNeeded,
  signOutOtherSessions,
  userForSession,
} from './accounts.ts';
import {
  activeTokenCount,
  authenticateApiToken,
  createApiToken,
  listApiTokens,
  MAX_ACTIVE_TOKENS_PER_USER,
  maxLevelForRole,
  membershipsFor,
  revokeApiToken,
  SCOPE_LEVELS,
  scopesForLevel,
  type TokenAccess,
  tokensWithoutExpiryCount,
} from './api-tokens.ts';
import { FailureLimiter } from './limiter.ts';
import { type OidcFlow, type OidcProvider, oidcPaths, sameIssuer } from './oidc.ts';
import {
  burnPasswordCheck,
  hashPassword,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  verifyPassword,
} from './passwords.ts';
import { PendingStore } from './pending.ts';
import {
  acceptInvite,
  addMember,
  createInvite,
  findInvite,
  inviteProblem,
  listAccounts,
  listMembers,
  listOpenInvites,
  PeopleError,
  removeMember,
  revokeInvite,
  roleIn,
  setRole,
} from './people.ts';
import { clientAddress, proxyMatcher } from './proxies.ts';
import { securityFindings } from './security-check.ts';
import { type SignInNow, type SignInSettings, STORED_PROVIDER_ID, ssoFingerprint } from './sign-in-settings.ts';
import { safeEqual } from './tokens.ts';
import {
  beginTwoStep,
  checkSecondStep,
  confirmTwoStep,
  disableTwoStep,
  isTwoStepOn,
  otpauthUrl,
  twoStepState,
} from './two-step.ts';

/**
 * First-run setup guard, while no user exists:
 *  - `windowEndsAt`: until then, setup needs no token (opened at each start; restart to reopen).
 *  - `token`: printed to the log; always works, and is the only way once the window closes.
 */
export interface SetupState {
  token: string | null;
  windowEndsAt: number | null;
  /** Configured window length; 0 = token only. Shown so the page can say what a restart does. */
  windowMinutes?: number;
  /**
   * Desktop app (RAILTALLY_DESKTOP): a key the app made and adds as a request header in its own
   * window only, for RailTally's exact address. With it setup needs no token, however long it
   * takes; any other browser or program on the computer still needs the token (Antigravity and
   * Codex reviews 2026-12-10; a header, since a cookie would also reach other ports).
   */
  desktopKey?: string | null;
}

/** The header the desktop app adds in its own window (see SetupState.desktopKey). */
export const DESKTOP_SETUP_HEADER = 'x-railtally-desktop-key';

/** An API token in the Authorization header. Such a request is signed in by the token only. */
export const BEARER = /^Bearer\s+(\S+)\s*$/i;

export const setupWindowOpen = (setup: SetupState, now = Date.now()): boolean =>
  setup.windowEndsAt !== null && now < setup.windowEndsAt;

/** Setup needs no token: the window is open, or this is the desktop app's own window. */
const setupOpenFor = (setup: SetupState, key: string | undefined): boolean =>
  setupWindowOpen(setup) || Boolean(setup.desktopKey && key && safeEqual(key, setup.desktopKey));

export interface AuthDeps {
  config: AuthConfig;
  getDb: () => Db | null;
  remoteAddress: (c: Context) => string | undefined;
  setup: SetupState;
  /** Single sign-on providers from environment variables, in login-page order. */
  oidc: OidcProvider[];
  /** Sign-in settings that can change while running (Settings → Admin → Sign-in). */
  signIn?: SignInSettings;
  log: Logger;
  limiter?: FailureLimiter;
  /** Called right after first-run setup creates the first collection (loads seed data). */
  onCollectionCreated?: (db: Db, collectionId: string) => void;
  /** Demo install only (RAILTALLY_DEMO): visitor sandboxes. */
  demo?: Demo | null;
  /** Called when setup turned the release check on, so it asks now rather than within the hour. */
  onUpdateCheckOn?: () => void;
}

export type AuthEnv = {
  Variables: {
    user: AuthUser | null;
    /** A trusted-header identity with no account yet (only meaningful during first-run setup). */
    headerIdentity: ExternalIdentity | null;
    /** Set when the request authenticated with an API token: what that token may touch. */
    apiToken: TokenAccess | null;
    /** Opened without signing in (Settings → Sign-in → Open without signing in). */
    openedAs: boolean;
  };
};

/**
 * Only same-site paths, so a crafted link can't bounce a fresh login to another site. Browsers
 * drop tabs and line breaks from addresses ("/<tab>/evil.example" becomes "//evil.example"), so
 * only printable characters are accepted, and no backslash anywhere (security review 2026-11-30).
 */
export function safeReturnTo(value: string | undefined): string {
  return value && value.length <= 2000 && /^\/(?![/\\])[\x21-\x7e]*$/.test(value) && !value.includes('\\')
    ? value
    : '/';
}

const LoginBody = z.object({
  username: z.string().max(200),
  password: z.string().max(MAX_PASSWORD_LENGTH),
  /** Also link the single sign-on sign-in waiting on the login page (the person said yes). */
  link: z.boolean().optional(),
  /** The authenticator app's 6-digit code (or a recovery code), for accounts with two-step sign-in. */
  code: z.string().max(40).optional(),
});

const CreateTokenBody = z.object({
  name: z.string().trim().min(1).max(100),
  scope: z.enum(SCOPE_LEVELS),
  collectionId: z.string().max(100).optional(),
  expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
});

const SetupBody = z.object({
  setupToken: z.string().max(200).optional(),
  method: z.enum(AUTH_MODES),
  displayName: z.string().trim().min(1).max(100).optional(),
  email: z.email().max(320).optional(),
  collectionName: z.string().trim().min(1).max(100),
  baseCurrency: z.string().regex(/^[A-Z]{3}$/, 'use a 3-letter ISO currency code, e.g. USD'),
  /** Metric or imperial display (storage never changes). */
  units: z.enum(UNIT_SYSTEMS).optional(),
  /** Regions you model: which built-in railways and locomotive models get loaded. */
  regions: z
    .array(z.enum(REGION_KEYS as [RegionKey, ...RegionKey[]]))
    .max(REGION_KEYS.length)
    .optional(),
  username: z.string().max(200).optional(),
  password: z.string().max(MAX_PASSWORD_LENGTH).optional(),
  /**
   * Desktop app window only: ask for a password when RailTally opens. Off (the default there):
   * it opens without signing in, and the password is optional.
   */
  askPassword: z.boolean().optional(),
  /**
   * Opt in to the community catalog at setup (the same install switches as Settings → Admin →
   * Online lookups, both off unless ticked). Sending needs lookups on, so it's ignored without.
   */
  catalogLookup: z.boolean().optional(),
  catalogSubmit: z.boolean().optional(),
  /** Opt in to road name lookups on Wikidata at setup (lookup.online; off unless ticked). */
  wikidataLookup: z.boolean().optional(),
  /** Opt in to checking GitHub for new releases at setup (update.check; off unless ticked). */
  updateCheck: z.boolean().optional(),
});

/** A single sign-on round trip in progress: which provider, and whether it links to an account. */
type LoginFlow = OidcFlow & {
  providerId: string;
  linkUserId: string | null;
  /** Test sign-in from the Sign-in screen: the hash of the details being tested. */
  test?: string;
};

export function createAuth(deps: AuthDeps) {
  const { config, log } = deps;
  // What sign-in looks like at this moment: environment variables, or the Sign-in screen's
  // stored choices where the environment leaves them open (data-model §13 2026-12-10).
  const live = (): SignInNow =>
    deps.signIn?.now() ?? { modes: config.modes, sessionDays: config.sessionDays, oidc: deps.oidc };
  const limiter = deps.limiter ?? new FailureLimiter();
  const flows = new PendingStore<LoginFlow>();
  const oidcList = () => live().oidc.map((p) => ({ id: p.id, name: p.displayName, loginUrl: oidcPaths(p.id).login }));
  const providerFor = (issuer: string) => live().oidc.find((p) => sameIssuer(p.issuer, issuer)) ?? null;
  /** Whether a sign-in method can be used to sign in with the current settings. */
  const usable = (m: { provider: string; issuer: string }) =>
    m.provider === 'local'
      ? live().modes.includes('local')
      : m.provider === 'oidc'
        ? live().modes.includes('oidc') && providerFor(m.issuer) !== null
        : live().modes.includes('trusted_header');
  const pendingSetups = new PendingStore<ExternalIdentity>();
  // A single sign-on identity with no account, arriving to use an invite link.
  const pendingInvites = new PendingStore<ExternalIdentity>();
  // A single sign-on identity with no account, waiting on the login page for its owner to
  // sign in with their password and link it (decided 2026-11-29).
  const pendingLinks = new PendingStore<ExternalIdentity & { providerName: string }>();
  const trustsPeer = proxyMatcher(config.trustedHeader?.proxies ?? []);
  // Rate limits key on the real client, not on the reverse proxy every request comes through.
  const trustsProxy = proxyMatcher([...(config.trustedProxies ?? []), ...(config.trustedHeader?.proxies ?? [])]);
  const clientIp = (c: Context) =>
    clientAddress(deps.remoteAddress(c), c.req.header('x-forwarded-for'), trustsProxy) ?? 'unknown';

  const secure = config.publicUrl.startsWith('https://');
  const cookieName = (base: string) => (secure ? `__Host-${base}` : base);
  const SESSION = cookieName('railtally_session');
  const FLOW = cookieName('railtally_oidc');
  const PENDING = cookieName('railtally_setup');
  const INVITE_PENDING = cookieName('railtally_invite');
  const LINK_PENDING = cookieName('railtally_link');
  const cookieOpts = { httpOnly: true, secure, sameSite: 'Lax', path: '/' } as const;
  /**
   * The session cookie is also Secure when this request came over HTTPS although the public
   * address is plain HTTP: the desktop app's network port for phones (5.2). Cookies ignore
   * ports, so without it the phone would send its session to the plain setup port on the same
   * address (Codex adversarial review 2026-12-10).
   */
  const sessionCookieOpts = (c: Context) =>
    ({ ...cookieOpts, secure: secure || new URL(c.req.url).protocol === 'https:' }) as const;

  const startSession = (c: Context, db: Db, user: AuthUser, method: 'local' | 'oidc') => {
    const token = createSession(db, {
      userId: user.id,
      method,
      userAgent: c.req.header('user-agent') ?? null,
      days: live().sessionDays,
    });
    recordLogin(db, user.id);
    setCookie(c, SESSION, token, { ...sessionCookieOpts(c), maxAge: live().sessionDays * 24 * 60 * 60 });
  };

  /**
   * Runs on every request: fills c.var.user (plus apiToken / headerIdentity).
   * Only rejects a request that presents a bad API token.
   */
  // On the demo, sandboxes are removed after `idleMinutes` with no visit, read from the
  // session's lastSeenAt: every visit is recorded there, so a sandbox is never swept before a
  // full idle window has passed (Codex review #41 and its review).
  const slideAfter = deps.demo ? 0 : undefined;

  const desktopWindow = (c: Context) => {
    const key = c.req.header(DESKTOP_SETUP_HEADER);
    return Boolean(deps.setup.desktopKey && key && safeEqual(key, deps.setup.desktopKey));
  };
  const publicHost = new URL(config.publicUrl).hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');
  /**
   * Who a request with no sign-in opens as (Settings → Sign-in → Open without signing in), or
   * null. Desktop app: only its own window (the per-start key). Other installs: any browser, but
   * only under the server's own address, localhost or a plain IP address, so a web page can't
   * reach it through a name it points at the server (DNS rebinding). Never on the demo.
   */
  const openAsFor = (c: Context, db: Db): AuthUser | null => {
    if (deps.demo) return null;
    const stored = getInstallSetting(db, 'signin.open_as');
    // Turned on for the other kind of install (a restored backup): not here.
    if (!stored || stored.scope !== (deps.setup.desktopKey ? 'app' : 'network')) return null;
    const userId = stored.userId;
    if (deps.setup.desktopKey) {
      if (!desktopWindow(c)) return null;
    } else {
      const ours = (raw: string) => {
        const host = raw
          .trim()
          .toLowerCase()
          .replace(/:\d+$/, '')
          .replace(/^\[(.*)\]$/, '$1');
        return host === publicHost || host === 'localhost' || isIP(host) !== 0;
      };
      if (!ours(c.req.header('host') ?? '')) return null;
      // Behind a trusted reverse proxy that sends its own upstream Host (such as 127.0.0.1), the
      // address the browser used is in X-Forwarded-Host: every entry must pass too (several
      // proxies, or a value a client sent through, can only make the check stricter, never
      // looser; Antigravity and Codex reviews 2026-12-10).
      const forwarded = trustsProxy(deps.remoteAddress(c)) ? c.req.header('x-forwarded-host') : undefined;
      if (forwarded && !forwarded.split(',').every(ours)) return null;
    }
    return activeUser(db, userId);
  };

  const identify: MiddlewareHandler<AuthEnv> = async (c, next) => {
    c.set('user', null);
    c.set('headerIdentity', null);
    c.set('apiToken', null);
    c.set('openedAs', false);
    const db = deps.getDb();

    const bearer = BEARER.exec(c.req.header('authorization') ?? '');
    if (bearer) {
      const found = db ? authenticateApiToken(db, bearer[1] ?? '') : null;
      if (!found) {
        c.header('WWW-Authenticate', 'Bearer error="invalid_token"');
        return c.json({ error: 'invalid_token' }, 401);
      }
      c.set('user', found.user);
      c.set('apiToken', found.access);
      return next();
    }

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
    if (db && token) c.set('user', userForSession(db, token, live().sessionDays, slideAfter));
    // A real sign-in wins; without one, the account it opens as (if that's turned on).
    if (db && !c.get('user')) {
      const auto = openAsFor(c, db);
      if (auto) {
        c.set('user', auto);
        c.set('openedAs', true);
      }
    }
    return next();
  };

  /** While they must pick their own password, a browser login reaches only these. */
  const PASSWORD_CHANGE_PATHS = new Set(['/api/me', '/api/me/account', '/api/me/password']);

  /** True when this request is a browser login that must pick its own password first. */
  const mustPickPassword = (c: Context<AuthEnv>): boolean => {
    const user = c.get('user');
    return !!user?.mustChangePassword && !c.get('apiToken') && !PASSWORD_CHANGE_PATHS.has(c.req.path);
  };
  const passwordChangeRequired = (c: Context<AuthEnv>) =>
    c.json({ error: 'password_change_required', ...say('server.routes.pickYourOwnPassword') }, 403);

  /**
   * Registered for all of /api right after identify, before any data route, so a temporary
   * password can't skip the password change by calling a route that checks access itself
   * (requireCollection, admin routes). Sign-in, sign-out and status stay open.
   */
  const passwordChangeGate: MiddlewareHandler<AuthEnv> = async (c, next) => {
    const path = c.req.path;
    const open = path === '/api/version' || path.startsWith('/api/auth/');
    if (!open && path.startsWith('/api/') && mustPickPassword(c)) return passwordChangeRequired(c);
    return next();
  };

  /** Rejects requests without a user. */
  const requireUser: MiddlewareHandler<AuthEnv> = async (c, next) => {
    const user = c.get('user');
    if (user) {
      if (mustPickPassword(c)) return passwordChangeRequired(c);
      return next();
    }
    if (c.get('headerIdentity')) return c.json({ error: 'not_invited' }, 403);
    return c.json({ error: 'unauthenticated' }, 401);
  };

  /** For routes a token must never reach (managing tokens, account settings). */
  const requireInteractive: MiddlewareHandler<AuthEnv> = async (c, next) => {
    if (c.get('apiToken')) return c.json({ error: 'session_required' }, 403);
    return requireUser(c, next);
  };

  /**
   * Requires a scope from token requests. Browser/proxy logins pass (their limits come
   * from the membership role, checked by the route). Put after requireUser.
   */
  const requireScope =
    (scope: TokenScope): MiddlewareHandler<AuthEnv> =>
    async (c, next) => {
      const token = c.get('apiToken');
      if (token && !token.scopes.includes(scope)) {
        return c.json({ error: 'insufficient_scope', required: scope }, 403);
      }
      return next();
    };

  const routes = new Hono<AuthEnv>();

  routes.get('/api/auth/status', (c) => {
    const db = deps.getDb();
    if (!db) return c.json({ error: 'starting' }, 503);
    const setupRequired = setupNeeded(db, !!deps.demo);
    const pending = setupRequired ? (pendingSetups.peek(getCookie(c, PENDING)) ?? c.get('headerIdentity')) : null;
    return c.json({
      setupRequired,
      setup: setupRequired
        ? {
            windowOpen: setupOpenFor(deps.setup, c.req.header(DESKTOP_SETUP_HEADER)),
            windowEndsAt: deps.setup.windowEndsAt,
            windowMinutes: deps.setup.windowMinutes ?? 0,
            always:
              Boolean(deps.setup.desktopKey) &&
              setupOpenFor({ ...deps.setup, windowEndsAt: null }, c.req.header(DESKTOP_SETUP_HEADER)),
          }
        : null,
      modes: live().modes,
      oidc: oidcList(),
      user: c.get('user'),
      openedAs: c.get('openedAs'),
      // The desktop app's own window (it sends the per-start key): no "Install on this device".
      desktopApp: desktopWindow(c),
      pendingIdentity: pending
        ? { provider: pending.provider, displayName: pending.displayName, email: pending.email }
        : null,
      pendingLink: c.get('user') && !c.get('openedAs') ? null : linkOffer(getCookie(c, LINK_PENDING)),
      demo: deps.demo
        ? { enabled: true, sandbox: c.get('user') ? deps.demo.info(db, (c.get('user') as AuthUser).id) : null }
        : null,
    });
  });

  // Demo install: "Try the demo" / "Start over". A plain form post; answers with a redirect.
  routes.post('/demo/start', async (c) => {
    const db = deps.getDb();
    if (!deps.demo) return c.json({ error: 'not_found' }, 404);
    if (!db) return c.json({ error: 'starting' }, 503);
    const current = c.get('user');
    if (current && !deps.demo.info(db, current.id)) return c.redirect('/', 303); // a real account
    const result = await deps.demo.start(db, current?.id ?? null, clientIp(c));
    if ('error' in result) return c.redirect(`/?demo=${result.error}`, 303);
    startSession(c, db, result.user, 'local');
    return c.redirect(`/c/${result.collectionId}`, 303);
  });

  /** What the login page shows about a sign-in waiting to be linked. */
  const linkOffer = (cookie: string | undefined) => {
    const p = pendingLinks.peek(cookie);
    return p ? { providerName: p.providerName, displayName: p.displayName, email: p.email } : null;
  };

  // "Don't link": forget the waiting sign-in.
  routes.delete('/api/auth/pending-link', (c) => {
    pendingLinks.take(getCookie(c, LINK_PENDING));
    deleteCookie(c, LINK_PENDING, cookieOpts);
    return c.body(null, 204);
  });

  routes.post('/api/setup', async (c) => {
    const db = deps.getDb();
    if (!db) return c.json({ error: 'starting' }, 503);
    if (!setupNeeded(db, !!deps.demo)) return c.json({ error: 'setup_already_done' }, 409);

    const parsed = SetupBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', details: z.flattenError(parsed.error) }, 400);
    const body = parsed.data;

    const ipKey = `setup-ip:${clientIp(c)}`;
    if (limiter.isBlocked(ipKey)) return c.json({ error: 'too_many_attempts' }, 429);
    if (!setupOpenFor(deps.setup, c.req.header(DESKTOP_SETUP_HEADER))) {
      if (!body.setupToken) {
        // "Window closed" only where there was a window: with none (the default), restarting
        // never opens one, so that answer would send people round in circles (Antigravity review
        // of ec1b20c).
        const error = (deps.setup.windowMinutes ?? 0) > 0 ? 'setup_window_closed' : 'setup_token_required';
        return c.json({ error }, 403);
      }
      if (!deps.setup.token || !safeEqual(body.setupToken, deps.setup.token)) {
        limiter.fail(ipKey);
        return c.json({ error: 'invalid_setup_token' }, 403);
      }
    }
    if (!live().modes.includes(body.method)) return c.json({ error: 'method_not_enabled' }, 400);

    let identity: {
      provider: typeof body.method;
      issuer: string;
      subject: string;
      passwordHash: string | null;
    } | null;
    let displayName = body.displayName;
    let email = body.email ?? null;

    // Desktop app: opens without signing in unless they asked for a password (the maintainer, 2026-12-10).
    const openWithoutSignIn = desktopWindow(c) && body.askPassword !== true;
    if (body.method === 'local') {
      const username = normalizeUsername(body.username ?? '');
      if (openWithoutSignIn && !body.password) {
        // No password for now: one can be added later in Settings → Account. The username
        // isn't stored then, so an empty one is fine (pre-beta review 2026-12-10).
        identity = null;
        if ((body.username ?? '').trim() && !username) return c.json({ error: 'invalid_username' }, 400);
      } else {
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
      }
      displayName ??= username || messageText('server.accounts.ownerName');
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
        units: body.units,
        identity,
        demo: !!deps.demo,
        // Saved with the account, so a setup can't end with no password and no way in.
        openWithoutSignIn,
        // The demo keeps its own settings.
        ...(deps.demo
          ? {}
          : {
              catalog: { lookup: body.catalogLookup === true, submit: body.catalogSubmit === true },
              wikidataLookup: body.wikidataLookup === true,
              updateCheck: body.updateCheck === true,
            }),
      });
    } catch (err) {
      if (err instanceof SetupAlreadyDoneError) return c.json({ error: 'setup_already_done' }, 409);
      throw err;
    }
    deps.setup.token = null;
    deps.setup.windowEndsAt = null;
    if (!deps.demo && body.updateCheck === true) deps.onUpdateCheckOn?.();
    deleteCookie(c, PENDING, cookieOpts);
    if (!openWithoutSignIn && identity && (identity.provider === 'local' || identity.provider === 'oidc'))
      startSession(c, db, result.user, identity.provider);
    log.info(
      `First-run setup complete: admin "${result.user.displayName}" ` +
        (identity ? `via ${identity.provider}` : 'with no password') +
        (openWithoutSignIn ? ', opening without sign-in in the desktop app' : ''),
    );
    // Regions first, so the seed below loads only them (none picked = North America).
    if (body.regions?.length) {
      updateSettings(
        db,
        { collectionId: result.collection.id, actor: { kind: 'user', userId: result.user.id } },
        { 'regions.mine': body.regions },
      );
    }
    try {
      deps.onCollectionCreated?.(db, result.collection.id);
    } catch (err) {
      // Seed data is a convenience; never fail setup because of it.
      log.error('Loading seed data into the new collection failed', err);
    }
    return c.json(result, 201);
  });

  /**
   * Whether the browser session this request came in on still stands, for the same person, with
   * no password to change: checked without pausing, right before a write that grants access (an
   * API token, an invite, a linked sign-in). A password reset while the request waited deletes
   * the session, so a request already in progress can't hand out access afterwards (Codex
   * adversarial review 2026-12-09, batch 1).
   */
  /** Who this request is signed in as right now, read again from the database. */
  const signedInAs = (c: Context, db: Db): AuthUser | null => {
    // The same source that signed the request in: the trusted proxy's header, or the session.
    const th = config.trustedHeader;
    const subject = th && trustsPeer(deps.remoteAddress(c)) ? c.req.header(th.userHeader)?.trim() : undefined;
    if (subject) return findUserByIdentity(db, 'trusted_header', '', subject)?.user ?? null;
    const token = getCookie(c, SESSION);
    const session = token ? userForSession(db, token, live().sessionDays) : null;
    return session ?? (c.get('openedAs') ? openAsFor(c, db) : null);
  };
  const stillSignedIn = (c: Context, db: Db, userId: string): boolean => {
    const now = signedInAs(c, db);
    return now !== null && now.id === userId && !now.mustChangePassword;
  };
  const SIGNED_OUT = Symbol('signed out');
  /**
   * Runs `write` only if still signed in, in one database transaction that holds the write lock
   * from the check to the write, so not even a reset from another process (the command line) can
   * land in between.
   */
  const whileSignedIn = <T>(c: Context, db: Db, userId: string, write: () => T): T | typeof SIGNED_OUT =>
    db.transaction(() => (stillSignedIn(c, db, userId) ? write() : SIGNED_OUT), { behavior: 'immediate' });
  const signedOut = (c: Context) =>
    c.json({ error: 'unauthenticated', ...say('server.routes.signedOutMeanwhile') }, 401);

  routes.post('/api/auth/login', async (c) => {
    if (!live().modes.includes('local')) return c.json({ error: 'not_found' }, 404);
    const db = deps.getDb();
    if (!db) return c.json({ error: 'starting' }, 503);
    const parsed = LoginBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_credentials' }, 401);

    const username = normalizeUsername(parsed.data.username) ?? parsed.data.username.toLowerCase();
    // Counted per address only (L1 design; the maintainer, 2026-11-30, L2 review A8). A per-username count
    // would let a bot guessing "admin" from anywhere keep the real administrator locked out.
    const keys = [`login-ip:${clientIp(c)}`];
    if (limiter.isBlocked(...keys)) {
      c.header('Retry-After', '900');
      return c.json({ error: 'too_many_attempts' }, 429);
    }

    const found = findUserByIdentity(db, 'local', '', username);
    limiter.start(...keys);
    let ok: boolean;
    try {
      ok = found?.passwordHash
        ? await verifyPassword(parsed.data.password, found.passwordHash)
        : await burnPasswordCheck(parsed.data.password);
    } finally {
      limiter.finish(...keys);
    }
    if (!ok || !found) {
      limiter.fail(...keys);
      return c.json({ error: 'invalid_credentials' }, 401);
    }
    // Checked again without pausing, right before the session is made: a reset or a turned-off
    // account while the (slow) password check ran means this password no longer opens it
    // (Codex adversarial review 2026-12-09).
    // In one transaction holding the write lock, so a reset from another process (the command
    // line) can't land between the check and the new session either.
    // Two-step sign-in: a right password alone isn't enough. A missing code isn't a failed guess
    // (the screen asks for it next); a wrong one counts against the address and the account.
    const twoStepKeys = [...keys, `totp-user:${found.user.id}`];
    const typedCode = parsed.data.code?.trim() ?? '';
    if (isTwoStepOn(db, found.user.id)) {
      if (limiter.isBlocked(...twoStepKeys)) {
        c.header('Retry-After', '900');
        return c.json({ error: 'too_many_attempts' }, 429);
      }
      if (!typedCode) return c.json({ error: 'code_required', ...say('server.routes.codeRequired') }, 401);
    }
    let badCode = false;
    const now = db.transaction(
      () => {
        const current = findUserByIdentity(db, 'local', '', username);
        if (!current || current.user.id !== found.user.id || current.passwordHash !== found.passwordHash) return null;
        if (isTwoStepOn(db, current.user.id) && !checkSecondStep(db, current.user.id, typedCode)) {
          badCode = true;
          return null;
        }
        startSession(c, db, current.user, 'local');
        return current;
      },
      { behavior: 'immediate' },
    );
    if (badCode) {
      limiter.fail(...twoStepKeys);
      return c.json({ error: 'invalid_code', ...say('server.routes.wrongCode') }, 401);
    }
    if (!now) return c.json({ error: 'invalid_credentials' }, 401);
    limiter.reset(...keys);
    limiter.reset(`totp-user:${found.user.id}`);
    // They signed in with their password and said yes to linking the waiting sign-in.
    let linked: 'ok' | 'already' | 'in_use' | 'change_password_first' | null = null;
    const waiting = parsed.data.link ? pendingLinks.take(getCookie(c, LINK_PENDING)) : null;
    if (waiting) {
      deleteCookie(c, LINK_PENDING, cookieOpts);
      try {
        const done = addSignInMethod(db, found.user.id, {
          provider: waiting.provider,
          issuer: waiting.issuer,
          subject: waiting.subject,
          passwordHash: null,
        });
        linked = done === 'added' ? 'ok' : 'already';
        if (done === 'added') log.info(`"${found.user.displayName}" linked ${waiting.providerName} at sign-in`);
      } catch (err) {
        if (!(err instanceof AccountRuleError)) throw err;
        if (err.code === 'in_use') linked = 'in_use';
        else if (err.code === 'must_change_password') linked = 'change_password_first';
        else throw err;
      }
    }
    return c.json({ user: now.user, linked });
  });

  routes.post('/api/auth/logout', (c) => {
    const db = deps.getDb();
    const token = getCookie(c, SESSION);
    if (db && token) deleteSession(db, token);
    deleteCookie(c, SESSION, sessionCookieOpts(c));
    return c.body(null, 204);
  });

  routes.get('/api/me', requireUser, (c) => c.json({ user: c.get('user') }));

  // A person's own display preferences (column order...), browser logins only.
  routes.get('/api/me/preferences', requireInteractive, (c) => {
    const db = deps.getDb();
    const user = c.get('user');
    if (!db || !user) return c.json({ error: 'starting' }, 503);
    return c.json({ preferences: getPreferences(db, user.id) });
  });
  routes.patch('/api/me/preferences', requireInteractive, async (c) => {
    const db = deps.getDb();
    const user = c.get('user');
    if (!db || !user) return c.json({ error: 'starting' }, 503);
    return c.json({ preferences: updatePreferences(db, user.id, await c.req.json().catch(() => null)) });
  });

  // Your own sign-in: whether you have a password here, and changing it (browser logins only).
  routes.get('/api/me/account', requireInteractive, (c) => {
    const db = deps.getDb();
    const user = c.get('user');
    if (!db || !user) return c.json({ error: 'starting' }, 503);
    return c.json({ user, username: localUsername(db, user.id), minPasswordLength: MIN_PASSWORD_LENGTH });
  });

  // Your signed-in browsers: see them, sign one out, or sign out all the others.
  routes.get('/api/me/sessions', requireInteractive, (c) => {
    const db = deps.getDb();
    const user = c.get('user');
    if (!db || !user) return c.json({ error: 'starting' }, 503);
    return c.json({ sessions: listSessions(db, user.id, getCookie(c, SESSION) ?? null) });
  });
  routes.delete('/api/me/sessions/:id', requireInteractive, (c) => {
    const db = deps.getDb();
    const user = c.get('user');
    if (!db || !user) return c.json({ error: 'starting' }, 503);
    if (!revokeSession(db, user.id, c.req.param('id'))) return c.json({ error: 'not_found' }, 404);
    return c.body(null, 204);
  });
  routes.post('/api/me/sessions/sign-out-others', requireInteractive, (c) => {
    const db = deps.getDb();
    const user = c.get('user');
    if (!db || !user) return c.json({ error: 'starting' }, 503);
    return c.json({ signedOut: signOutOtherSessions(db, user.id, getCookie(c, SESSION) ?? null) });
  });

  // Two-step sign-in (authenticator app) for a password sign-in. Turning it on or off needs the
  // account's password again, and signs out the other browsers.
  const TwoStepBody = z.object({
    password: z.string().max(MAX_PASSWORD_LENGTH).optional(),
    code: z.string().max(40).optional(),
  });
  const checkOwnPassword = async (c: Context, db: Db, userId: string, password: string | undefined) => {
    const hash = passwordHashOf(db, userId);
    if (!hash) return c.json({ error: 'no_password', ...say('server.routes.youDonTSign') }, 400);
    const key = `password-user:${userId}`;
    if (limiter.isBlocked(key)) return c.json({ error: 'too_many_attempts' }, 429);
    limiter.start(key);
    let right: boolean;
    try {
      right = await verifyPassword(password ?? '', hash);
    } finally {
      limiter.finish(key);
    }
    if (!right) {
      limiter.fail(key);
      return c.json({ error: 'wrong_password', ...say('server.routes.isnTYourCurrent') }, 400);
    }
    limiter.reset(key);
    return null;
  };
  routes.get('/api/me/two-step', requireInteractive, (c) => {
    const db = deps.getDb();
    const user = c.get('user');
    if (!db || !user) return c.json({ error: 'starting' }, 503);
    return c.json({ ...twoStepState(db, user.id), canUse: passwordHashOf(db, user.id) !== null });
  });
  routes.post('/api/me/two-step/start', requireInteractive, async (c) => {
    const db = deps.getDb();
    const user = c.get('user');
    if (!db || !user) return c.json({ error: 'starting' }, 503);
    const body = TwoStepBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_request' }, 400);
    const hashBefore = passwordHashOf(db, user.id);
    const refused = await checkOwnPassword(c, db, user.id, body.data.password);
    if (refused) return refused;
    // Still the same sign-in and the same password as when it was checked (a password change or
    // sign-out while the check ran must not let the old one through; Codex review of cc832a9).
    const secret = whileSignedIn(c, db, user.id, () =>
      passwordHashOf(db, user.id) === hashBefore ? beginTwoStep(db, user.id) : SIGNED_OUT,
    );
    if (secret === SIGNED_OUT) return signedOut(c);
    if (!secret) return c.json({ error: 'already_on', ...say('server.routes.twoStepAlreadyOn') }, 409);
    return c.json({ secret, otpauthUrl: otpauthUrl(secret, localUsername(db, user.id) ?? user.displayName) });
  });
  routes.post('/api/me/two-step/confirm', requireInteractive, async (c) => {
    const db = deps.getDb();
    const user = c.get('user');
    if (!db || !user) return c.json({ error: 'starting' }, 503);
    const body = TwoStepBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_request' }, 400);
    const key = `totp-setup:${user.id}`;
    if (limiter.isBlocked(key)) return c.json({ error: 'too_many_attempts' }, 429);
    const codes = whileSignedIn(c, db, user.id, () => confirmTwoStep(db, user.id, body.data.code ?? ''));
    if (codes === SIGNED_OUT) return signedOut(c);
    if (!codes) {
      limiter.fail(key);
      return c.json({ error: 'invalid_code', ...say('server.routes.wrongCode') }, 400);
    }
    limiter.reset(key);
    signOutOtherSessions(db, user.id, getCookie(c, SESSION) ?? null);
    log.info(`Two-step sign-in turned on for "${user.displayName}"`);
    return c.json({ recoveryCodes: codes });
  });
  routes.post('/api/me/two-step/disable', requireInteractive, async (c) => {
    const db = deps.getDb();
    const user = c.get('user');
    if (!db || !user) return c.json({ error: 'starting' }, 503);
    const body = TwoStepBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_request' }, 400);
    const hashBefore = passwordHashOf(db, user.id);
    const refused = await checkOwnPassword(c, db, user.id, body.data.password);
    if (refused) return refused;
    const done = whileSignedIn(c, db, user.id, () => {
      if (passwordHashOf(db, user.id) !== hashBefore) return SIGNED_OUT;
      disableTwoStep(db, user.id);
      signOutOtherSessions(db, user.id, getCookie(c, SESSION) ?? null);
      return true;
    });
    if (done === SIGNED_OUT) return signedOut(c);
    log.info(`Two-step sign-in turned off for "${user.displayName}"`);
    return c.body(null, 204);
  });

  const PasswordBody = z.object({
    currentPassword: z.string().max(MAX_PASSWORD_LENGTH),
    newPassword: z.string().max(MAX_PASSWORD_LENGTH),
  });
  routes.post('/api/me/password', requireInteractive, async (c) => {
    const db = deps.getDb();
    const user = c.get('user');
    if (!db || !user) return c.json({ error: 'starting' }, 503);
    const parsed = PasswordBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request' }, 400);
    const hash = passwordHashOf(db, user.id);
    if (!hash) return c.json({ error: 'no_password', ...say('server.routes.youDonTSign') }, 400);
    const key = `password-user:${user.id}`;
    if (limiter.isBlocked(key)) return c.json({ error: 'too_many_attempts' }, 429);
    limiter.start(key);
    let right: boolean;
    try {
      right = await verifyPassword(parsed.data.currentPassword, hash);
    } finally {
      limiter.finish(key);
    }
    if (!right) {
      limiter.fail(key);
      return c.json({ error: 'wrong_password', ...say('server.routes.isnTYourCurrent') }, 400);
    }
    limiter.reset(key);
    const { newPassword } = parsed.data;
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      return c.json(
        { error: 'weak_password', ...say('server.routes.weakPassword', { count: MIN_PASSWORD_LENGTH }) },
        400,
      );
    }
    if (newPassword === parsed.data.currentPassword) {
      return c.json({ error: 'same_password', ...say('server.routes.pickPasswordDifferentFrom') }, 400);
    }
    const newHash = await hashPassword(newPassword);
    try {
      // Only if the password is still the one just checked: a reset meanwhile wins.
      setPassword(db, user.id, newHash, {
        temporary: false,
        keepSessionToken: getCookie(c, SESSION) ?? null,
        ifCurrentHash: hash,
      });
    } catch (err) {
      return accountError(c, err);
    }
    log.info(`Password changed for "${user.displayName}"`);
    return c.json({ user: { ...user, mustChangePassword: false } });
  });

  const accountError = (c: Context, err: unknown) => {
    if (err instanceof AccountRuleError) {
      return c.json(
        { error: err.code, message: err.message, messageKey: err.messageKey, params: err.params },
        err.code === 'not_found' ? 404 : 409,
      );
    }
    throw err;
  };

  // --- Your sign-in methods (decided 2026-11-29) --------------------------------------
  // Browser login only. Linking a provider = signing in with it while signed in here.

  const describeMethod = (m: SignInMethodRow) => {
    if (m.provider === 'local')
      return {
        label: messageText('server.accounts.methodPassword'),
        detail: messageText('server.accounts.methodUsername', { username: m.subject }),
      };
    if (m.provider === 'trusted_header')
      return { label: messageText('server.accounts.methodProxy'), detail: m.subject };
    const p = providerFor(m.issuer);
    let host = m.issuer;
    try {
      host = new URL(m.issuer).host;
    } catch {
      // keep the raw issuer
    }
    return p
      ? { label: p.displayName, detail: host }
      : { label: messageText('server.accounts.methodGone'), detail: host };
  };

  routes.get('/api/me/sign-in-methods', requireInteractive, (c) => {
    const db = deps.getDb();
    const user = c.get('user');
    if (!db || !user) return c.json({ error: 'starting' }, 503);
    const mine = listSignInMethods(db, user.id);
    const usableCount = mine.filter(usable).length;
    return c.json({
      methods: mine.map((m) => ({
        id: m.id,
        provider: m.provider,
        ...describeMethod(m),
        usable: usable(m),
        createdAt: m.createdAt,
        // Keep at least one that works now.
        canRemove: usableCount > 1 || !usable(m),
      })),
      canAddPassword: live().modes.includes('local') && !mine.some((m) => m.provider === 'local'),
      providers: live().modes.includes('oidc')
        ? oidcList()
            .filter((p) => {
              const provider = live().oidc.find((x) => x.id === p.id);
              return !mine.some((m) => m.provider === 'oidc' && provider && sameIssuer(provider.issuer, m.issuer));
            })
            .map((p) => ({ id: p.id, name: p.name }))
        : [],
      minPasswordLength: MIN_PASSWORD_LENGTH,
    });
  });

  // Starts linking a provider. A POST (so another site can't start it for you), answered with
  // the address to send the browser to.
  routes.post('/api/me/sign-in-methods/oidc/:providerId', requireInteractive, async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'unauthenticated' }, 401);
    const provider = live().modes.includes('oidc') ? live().oidc.find((p) => p.id === c.req.param('providerId')) : null;
    if (!provider) return c.json({ error: 'not_found', ...say('server.routes.signProviderSetUp') }, 404);
    const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const returnTo = safeReturnTo(typeof body.returnTo === 'string' ? body.returnTo : undefined);
    try {
      return c.json({ redirectTo: await beginOidc(c, provider, returnTo, user.id) });
    } catch (err) {
      log.error(`OIDC link could not start for ${provider.displayName}`, err);
      return c.json(
        { error: 'oidc_unavailable', ...say('server.routes.providerDown', { provider: provider.displayName }) },
        502,
      );
    }
  });

  const AddPasswordBody = z.object({
    username: z.string().max(200),
    password: z.string().max(MAX_PASSWORD_LENGTH),
  });
  routes.post('/api/me/sign-in-methods/password', requireInteractive, async (c) => {
    const db = deps.getDb();
    const user = c.get('user');
    if (!db || !user) return c.json({ error: 'starting' }, 503);
    if (!live().modes.includes('local')) {
      return c.json({ error: 'local_disabled', ...say('server.routes.passwordSignTurnedOff') }, 400);
    }
    const parsed = AddPasswordBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request' }, 400);
    const username = normalizeUsername(parsed.data.username);
    if (!username) {
      return c.json({ error: 'invalid_username', ...say('server.routes.pickUsernameLettersNumbers') }, 400);
    }
    if (parsed.data.password.length < MIN_PASSWORD_LENGTH) {
      return c.json(
        { error: 'weak_password', ...say('server.routes.weakPassword', { count: MIN_PASSWORD_LENGTH }) },
        400,
      );
    }
    const passwordHash = await hashPassword(parsed.data.password);
    try {
      const done = whileSignedIn(c, db, user.id, () =>
        addSignInMethod(db, user.id, { provider: 'local', issuer: '', subject: username, passwordHash }),
      );
      if (done === SIGNED_OUT) return signedOut(c);
    } catch (err) {
      return accountError(c, err);
    }
    log.info(`"${user.displayName}" added a password (username ${username})`);
    return c.json({ username }, 201);
  });

  routes.delete('/api/me/sign-in-methods/:identityId', requireInteractive, (c) => {
    const db = deps.getDb();
    const user = c.get('user');
    if (!db || !user) return c.json({ error: 'starting' }, 503);
    try {
      removeSignInMethod(db, user.id, c.req.param('identityId'), usable, getCookie(c, SESSION) ?? null);
    } catch (err) {
      return accountError(c, err);
    }
    log.info(`"${user.displayName}" removed a sign-in method`);
    return c.body(null, 204);
  });

  // --- Accounts (instance administrators, decided 2026-11-28) ------------------------
  // Browser login + administrator only, like the reset: never API tokens or MCP.

  const requireAdmin: MiddlewareHandler<AuthEnv> = async (c, next) => {
    if (!c.get('user')?.isInstanceAdmin) {
      return c.json({ error: 'forbidden', ...say('server.routes.administratorDo') }, 403);
    }
    return next();
  };

  /** Does "Open without signing in" really let network visitors in as an active account (same rules as openAsFor)? */
  const openedToNetwork = (db: Db): boolean => {
    if (deps.demo || deps.setup.desktopKey) return false;
    const stored = getInstallSetting(db, 'signin.open_as');
    return stored?.scope === 'network' && activeUser(db, stored.userId) !== null;
  };
  // Settings → Admin → Security check: plain-language warnings about how the install is set up.
  routes.get('/api/admin/security-check', requireInteractive, requireAdmin, (c) => {
    const db = deps.getDb();
    if (!db) return c.json({ error: 'starting' }, 503);
    const adminsWithoutTwoStep = listAllAccounts(db).filter(
      (a) => a.isInstanceAdmin && a.disabledAt === null && a.username && !isTwoStepOn(db, a.id),
    ).length;
    return c.json({
      findings: securityFindings({
        publicUrl: config.publicUrl,
        modes: live().modes,
        trustedProxies: config.trustedProxies ?? [],
        headerProxies: config.trustedHeader?.proxies ?? [],
        adminsWithoutTwoStep,
        tokensWithoutExpiry: tokensWithoutExpiryCount(db),
        openWithoutSignIn: openedToNetwork(db),
      }),
    });
  });

  routes.get('/api/admin/accounts', requireInteractive, requireAdmin, (c) => {
    const db = deps.getDb();
    if (!db) return c.json({ error: 'starting' }, 503);
    return c.json({
      accounts: listAllAccounts(db),
      canCreate: live().modes.includes('local'),
      minPasswordLength: MIN_PASSWORD_LENGTH,
    });
  });

  const NewAccountBody = z.object({
    username: z.string().max(64),
    displayName: z.string().trim().max(80).optional(),
    password: z.string().max(MAX_PASSWORD_LENGTH),
    /** Optional: a collection the administrator owns, to put them in straight away. */
    collectionId: z.string().min(1).optional(),
    role: z.enum(['owner', 'editor', 'viewer']).optional(),
  });
  routes.post('/api/admin/accounts', requireInteractive, requireAdmin, async (c) => {
    const db = deps.getDb();
    const admin = c.get('user');
    if (!db || !admin) return c.json({ error: 'starting' }, 503);
    if (!live().modes.includes('local')) {
      return c.json({ error: 'method_not_enabled', ...say('server.routes.passwordSignTurnedOff2') }, 400);
    }
    const parsed = NewAccountBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request' }, 400);
    const body = parsed.data;
    const username = normalizeUsername(body.username);
    if (!username) {
      return c.json({ error: 'invalid_username', ...say('server.routes.pickUsernameLettersNumbers') }, 400);
    }
    if (body.password.length < MIN_PASSWORD_LENGTH) {
      return c.json(
        { error: 'weak_password', ...say('server.routes.weakPassword', { count: MIN_PASSWORD_LENGTH }) },
        400,
      );
    }
    if (body.collectionId && roleIn(db, body.collectionId, admin.id) !== 'owner') {
      return c.json({ error: 'forbidden', ...say('server.routes.youAddThemCollection') }, 403);
    }
    let created: AuthUser;
    try {
      created = createAccount(db, {
        displayName: body.displayName || username,
        email: null,
        identity: { provider: 'local', issuer: '', subject: username, passwordHash: await hashPassword(body.password) },
        mustChangePassword: true,
      });
    } catch (err) {
      if (err instanceof AccountExistsError) {
        return c.json({ error: 'account_exists', ...say('server.routes.usernameTaken') }, 409);
      }
      throw err;
    }
    if (body.collectionId) addMember(db, body.collectionId, created.id, body.role ?? 'editor');
    log.info(`Administrator "${admin.displayName}" created the account "${username}"`);
    return c.json({ account: created }, 201);
  });

  routes.patch('/api/admin/accounts/:userId', requireInteractive, requireAdmin, async (c) => {
    const db = deps.getDb();
    const admin = c.get('user');
    if (!db || !admin) return c.json({ error: 'starting' }, 503);
    const parsed = z.object({ isInstanceAdmin: z.boolean() }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request' }, 400);
    try {
      const after = setInstanceAdmin(db, c.req.param('userId'), parsed.data.isInstanceAdmin);
      log.info(
        `Administrator "${admin.displayName}" set administrator=${after.isInstanceAdmin} for "${after.displayName}"`,
      );
    } catch (err) {
      return accountError(c, err);
    }
    return c.json({ accounts: listAllAccounts(db) });
  });

  // A temporary password for someone who forgot theirs: they pick their own at the next sign-in.
  routes.post('/api/admin/accounts/:userId/password', requireInteractive, requireAdmin, async (c) => {
    const db = deps.getDb();
    const admin = c.get('user');
    if (!db || !admin) return c.json({ error: 'starting' }, 503);
    const parsed = z
      .object({ password: z.string().max(MAX_PASSWORD_LENGTH) })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request' }, 400);
    if (parsed.data.password.length < MIN_PASSWORD_LENGTH) {
      return c.json(
        { error: 'weak_password', ...say('server.routes.weakPassword', { count: MIN_PASSWORD_LENGTH }) },
        400,
      );
    }
    const userId = c.req.param('userId');
    if (userId === admin.id) {
      return c.json({ error: 'own_account', ...say('server.routes.changeYourOwnPassword') }, 400);
    }
    try {
      setPassword(db, userId, await hashPassword(parsed.data.password), { temporary: true, keepSessionToken: null });
    } catch (err) {
      return accountError(c, err);
    }
    log.info(`Administrator "${admin.displayName}" set a temporary password for account ${userId}`);
    return c.json({ accounts: listAllAccounts(db) });
  });

  // --- Collections ---------------------------------------------------------

  routes.get('/api/collections', requireUser, requireScope('read'), (c) => {
    const db = deps.getDb();
    const user = c.get('user');
    if (!db || !user) return c.json({ error: 'starting' }, 503);
    const token = c.get('apiToken');
    const mine = membershipsFor(db, user.id).filter((m) => !token || m.collectionId === token.collectionId);
    return c.json({ collections: mine.map((m) => ({ id: m.collectionId, name: m.name, role: m.role })) });
  });

  // Anyone signed in can create collections (decided 2026-11-28), from a browser login.
  // Starter lists come from the seed (as for the first collection) unless lists are copied.
  routes.post('/api/collections', requireInteractive, async (c) => {
    const db = deps.getDb();
    const user = c.get('user');
    if (!db || !user) return c.json({ error: 'starting' }, 503);
    const created = createCollection(db, user.id, await c.req.json().catch(() => null));
    if (!created.copiedLists) deps.onCollectionCreated?.(db, created.id);
    return c.json({ collection: { id: created.id, name: created.name, role: 'owner' } }, 201);
  });

  // --- People and invites (multi-collection batch 2, decided 2026-11-28) -----------
  // Browser logins only. Any member sees who's in; owners change roles, remove people,
  // add accounts and make invite links; anyone can leave (except the last owner).

  const people = (c: Context<AuthEnv>) => {
    const db = deps.getDb();
    const user = c.get('user');
    if (!db || !user) return null;
    const collectionId = c.req.param('collectionId') ?? '';
    return { db, user, collectionId, role: roleIn(db, collectionId, user.id) };
  };
  const peopleError = (c: Context, err: unknown) => {
    if (err instanceof PeopleError)
      return c.json(
        { error: err.code, message: err.message, messageKey: err.messageKey, params: err.params },
        err.status,
      );
    throw err;
  };
  const notMember = (c: Context) => c.json({ error: 'not_found' }, 404);
  const ownersOnly = (c: Context) =>
    c.json({ error: 'forbidden', ...say('server.routes.collectionOwnerManagePeople') }, 403);
  const RoleBody = z.object({ role: z.enum(['owner', 'editor', 'viewer']) });

  routes.get('/api/collections/:collectionId/people', requireInteractive, (c) => {
    const p = people(c);
    if (!p) return c.json({ error: 'starting' }, 503);
    if (!p.role) return notMember(c);
    return c.json({
      you: { userId: p.user.id, role: p.role },
      members: listMembers(p.db, p.collectionId),
      invites: p.role === 'owner' ? listOpenInvites(p.db, p.collectionId) : [],
    });
  });

  routes.patch('/api/collections/:collectionId/people/:userId', requireInteractive, async (c) => {
    const p = people(c);
    if (!p) return c.json({ error: 'starting' }, 503);
    if (!p.role) return notMember(c);
    if (p.role !== 'owner') return ownersOnly(c);
    const parsed = RoleBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request' }, 400);
    try {
      setRole(p.db, p.collectionId, c.req.param('userId'), parsed.data.role);
    } catch (err) {
      return peopleError(c, err);
    }
    return c.json({ members: listMembers(p.db, p.collectionId) });
  });

  routes.delete('/api/collections/:collectionId/people/:userId', requireInteractive, (c) => {
    const p = people(c);
    if (!p) return c.json({ error: 'starting' }, 503);
    if (!p.role) return notMember(c);
    const target = c.req.param('userId');
    if (target !== p.user.id && p.role !== 'owner') return ownersOnly(c);
    try {
      removeMember(p.db, p.collectionId, target);
    } catch (err) {
      return peopleError(c, err);
    }
    return c.body(null, 204);
  });

  routes.post('/api/collections/:collectionId/people', requireInteractive, async (c) => {
    const p = people(c);
    if (!p) return c.json({ error: 'starting' }, 503);
    if (!p.role) return notMember(c);
    if (p.role !== 'owner') return ownersOnly(c);
    const parsed = RoleBody.extend({ userId: z.string().min(1) }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request' }, 400);
    try {
      addMember(p.db, p.collectionId, parsed.data.userId, parsed.data.role);
    } catch (err) {
      return peopleError(c, err);
    }
    return c.json({ members: listMembers(p.db, p.collectionId) }, 201);
  });

  routes.post('/api/collections/:collectionId/invites', requireInteractive, async (c) => {
    const p = people(c);
    if (!p) return c.json({ error: 'starting' }, 503);
    if (!p.role) return notMember(c);
    if (p.role !== 'owner') return ownersOnly(c);
    const parsed = z.object({ role: z.enum(INVITE_ROLES) }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request' }, 400);
    // Still signed in, and still the owner, at the moment the invite is made.
    const invite = whileSignedIn(c, p.db, p.user.id, () =>
      membershipsFor(p.db, p.user.id).find((m) => m.collectionId === p.collectionId)?.role === 'owner'
        ? createInvite(p.db, p.collectionId, p.user.id, parsed.data.role)
        : null,
    );
    if (invite === SIGNED_OUT) return signedOut(c);
    if (invite === null) return ownersOnly(c);
    // The link is shown once; only its hash is kept.
    return c.json(
      { id: invite.id, link: `${config.publicUrl}/invite/${invite.token}`, expiresAt: invite.expiresAt },
      201,
    );
  });

  routes.delete('/api/collections/:collectionId/invites/:inviteId', requireInteractive, (c) => {
    const p = people(c);
    if (!p) return c.json({ error: 'starting' }, 503);
    if (!p.role) return notMember(c);
    if (p.role !== 'owner') return ownersOnly(c);
    revokeInvite(p.db, p.collectionId, c.req.param('inviteId'));
    return c.body(null, 204);
  });

  // Only administrators see everyone who has an account (the maintainer, 2026-11-30, L2 review A9).
  // Collection owners who aren't administrators add people with invite links.
  routes.get('/api/accounts', requireInteractive, requireAdmin, (c) => {
    const db = deps.getDb();
    if (!db) return c.json({ error: 'starting' }, 503);
    return c.json({ accounts: listAccounts(db) });
  });

  // Public: what an invite link is for, and how the person can join.
  routes.get('/api/invites/:token', (c) => {
    const db = deps.getDb();
    if (!db) return c.json({ error: 'starting' }, 503);
    const invite = findInvite(db, c.req.param('token'));
    if (!invite) return c.json({ error: 'not_found', ...say('server.routes.inviteLinkValid') }, 404);
    const pending = pendingInvites.peek(getCookie(c, INVITE_PENDING)) ?? c.get('headerIdentity');
    return c.json({
      collectionName: invite.collectionName,
      role: invite.role,
      invitedBy: invite.invitedBy,
      problem: invite.problem,
      // Opened without signing in: an invite is for the person holding the link, so it offers a
      // new account or a sign-in, not "join as" the account it opened as (Antigravity review).
      user: c.get('openedAs') ? null : c.get('user'),
      pendingIdentity: pending
        ? { provider: pending.provider, displayName: pending.displayName, email: pending.email }
        : null,
      modes: live().modes,
      oidc: oidcList(),
    });
  });

  // Joins with the invite: as the signed-in person, as the single sign-on identity that just
  // came back with no account (an account is made for it), or with a new local account.
  // Never with an API token: a token is tied to one collection and may not join another
  // (Codex review #19).
  routes.post('/api/invites/:token/accept', async (c) => {
    if (c.get('apiToken')) return c.json({ error: 'session_required' }, 403);
    const db = deps.getDb();
    if (!db) return c.json({ error: 'starting' }, 503);
    const token = c.req.param('token');
    const invite = findInvite(db, token);
    if (!invite) return c.json({ error: 'not_found', ...say('server.routes.inviteLinkValid') }, 404);
    if (invite.problem) return peopleError(c, inviteProblem(invite.problem));
    let user = c.get('openedAs') ? null : c.get('user');
    let method: 'local' | 'oidc' | null = null;
    /** The account to make, if the person has none: made only together with accepting. */
    let newAccount: Parameters<typeof createAccount>[1] | null = null;
    let fromPending = false;
    if (!user) {
      const ext = pendingInvites.peek(getCookie(c, INVITE_PENDING)) ?? c.get('headerIdentity');
      const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      if (ext) {
        newAccount = {
          displayName: ext.displayName ?? ext.subject,
          email: ext.email,
          identity: { provider: ext.provider, issuer: ext.issuer, subject: ext.subject, passwordHash: null },
        };
        method = ext.provider === 'oidc' ? 'oidc' : null;
        fromPending = true;
      } else if (live().modes.includes('local') && typeof body.username === 'string') {
        const username = normalizeUsername(body.username);
        if (!username)
          return c.json({ error: 'invalid_username', ...say('server.routes.pickUsernameLettersNumbers') }, 400);
        const password = typeof body.password === 'string' ? body.password : '';
        if (password.length < MIN_PASSWORD_LENGTH) {
          return c.json(
            { error: 'weak_password', ...say('server.routes.weakPassword', { count: MIN_PASSWORD_LENGTH }) },
            400,
          );
        }
        // Sign-in refuses anything longer, so an account made with one could never sign in (TS-1).
        if (password.length > MAX_PASSWORD_LENGTH) {
          return c.json(
            { error: 'long_password', ...say('server.routes.longPassword', { count: MAX_PASSWORD_LENGTH }) },
            400,
          );
        }
        const displayName =
          typeof body.displayName === 'string' && body.displayName.trim()
            ? body.displayName.trim().slice(0, 80)
            : username;
        newAccount = {
          displayName,
          email: null,
          identity: { provider: 'local', issuer: '', subject: username, passwordHash: await hashPassword(password) },
        };
        method = 'local';
      } else {
        return c.json({ error: 'unauthenticated', ...say('server.routes.signCreateAccountFirst') }, 401);
      }
    }
    // The new account and accepting happen in one transaction with one clock reading: another
    // person may have used the link (or it may have expired) while this request waited on its
    // body or the password hash, and then no account is left behind (Codex review #39 and its
    // review).
    let collectionId: string;
    try {
      const now = Date.now();
      const joined = db.transaction(() => {
        const who = user ?? createAccount(db, newAccount as Parameters<typeof createAccount>[1]);
        return { who, collectionId: acceptInvite(db, token, who, now) };
      });
      user = joined.who;
      collectionId = joined.collectionId;
    } catch (err) {
      if (err instanceof AccountExistsError) {
        return c.json({ error: 'account_exists', ...say('server.routes.usernameTakenSignInstead') }, 409);
      }
      return peopleError(c, err);
    }
    if (fromPending) {
      pendingInvites.take(getCookie(c, INVITE_PENDING));
      deleteCookie(c, INVITE_PENDING, cookieOpts);
    }
    if (method) startSession(c, db, user, method);
    log.info(`"${user.displayName}" joined collection ${collectionId} with an invite (${invite.role})`);
    return c.json({ collectionId });
  });

  // --- API tokens (managed from a real login only) --------------------------

  routes.get('/api/tokens', requireInteractive, (c) => {
    const db = deps.getDb();
    const user = c.get('user');
    if (!db || !user) return c.json({ error: 'starting' }, 503);
    return c.json({ tokens: listApiTokens(db, user.id) });
  });

  routes.post('/api/tokens', requireInteractive, async (c) => {
    const db = deps.getDb();
    const user = c.get('user');
    if (!db || !user) return c.json({ error: 'starting' }, 503);
    const parsed = CreateTokenBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', details: z.flattenError(parsed.error) }, 400);
    const body = parsed.data;

    const mine = membershipsFor(db, user.id);
    const membership = body.collectionId
      ? mine.find((m) => m.collectionId === body.collectionId)
      : mine.length === 1
        ? mine[0]
        : undefined;
    if (!membership) {
      return c.json({ error: body.collectionId ? 'collection_not_found' : 'collection_required' }, 400);
    }
    if (!scopesForLevel(maxLevelForRole(membership.role)).includes(body.scope)) {
      return c.json({ error: 'scope_exceeds_role', role: membership.role }, 403);
    }
    if (activeTokenCount(db, user.id) >= MAX_ACTIVE_TOKENS_PER_USER) {
      return c.json({ error: 'too_many_tokens', max: MAX_ACTIVE_TOKENS_PER_USER }, 409);
    }

    const made = whileSignedIn(c, db, user.id, () => {
      const created = createApiToken(db, {
        userId: user.id,
        collectionId: membership.collectionId,
        name: body.name,
        level: body.scope,
        expiresInDays: body.expiresInDays ?? null,
      });
      writeAudit(db, {
        collectionId: membership.collectionId,
        actor: { kind: 'user', userId: user.id },
        action: 'create',
        targetType: 'api_token',
        targetId: created.summary.id,
        changes: { name: [null, created.summary.name], scopes: [null, created.summary.scopes] },
      });
      return created;
    });
    if (made === SIGNED_OUT) return signedOut(c);
    const { token, summary } = made;
    // The only time the full token is ever returned.
    return c.json({ token, ...summary }, 201);
  });

  routes.delete('/api/tokens/:id', requireInteractive, (c) => {
    const db = deps.getDb();
    const user = c.get('user');
    if (!db || !user) return c.json({ error: 'starting' }, 503);
    const revoked = revokeApiToken(db, user.id, c.req.param('id'));
    if (!revoked) return c.json({ error: 'not_found' }, 404);
    writeAudit(db, {
      collectionId: revoked.collectionId,
      actor: { kind: 'user', userId: user.id },
      action: 'delete',
      targetType: 'api_token',
      targetId: c.req.param('id'),
    });
    return c.body(null, 204);
  });

  // --- Single sign-on: one login + callback address per provider ---------------------

  /** Sends the browser to the provider; `linkUserId` adds the result to that account. */
  const beginOidc = async (
    c: Context,
    provider: OidcProvider,
    returnTo: string,
    linkUserId: string | null,
    test?: string,
  ): Promise<string> => {
    const { redirectTo, flow } = await provider.begin(returnTo);
    setCookie(c, FLOW, flows.put({ ...flow, providerId: provider.id, linkUserId, ...(test ? { test } : {}) }), {
      ...cookieOpts,
      maxAge: 10 * 60,
    });
    return redirectTo;
  };

  /** Back from linking: to where they started, with the outcome for the page to show. */
  const linkResult = (c: Context, returnTo: string, result: string) =>
    c.redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}linked=${result}`, 302);

  // Providers can change while running (Sign-in screen), so the addresses look one up each time.
  const providerById = (id: string) =>
    live().modes.includes('oidc') ? (live().oidc.find((p) => p.id === id) ?? null) : null;

  const oidcLogin = async (c: Context, id: string) => {
    const provider = providerById(id);
    if (!provider) return c.json({ error: 'not_found' }, 404);
    try {
      return c.redirect(await beginOidc(c, provider, safeReturnTo(c.req.query('returnTo')), null), 302);
    } catch (err) {
      log.error(`OIDC login could not start for ${provider.displayName} (is the identity provider reachable?)`, err);
      return c.json({ error: 'oidc_unavailable' }, 502);
    }
  };

  const oidcCallback = async (c: Context, id: string) => {
    const paths = oidcPaths(id);
    const flow = flows.take(getCookie(c, FLOW));
    deleteCookie(c, FLOW, cookieOpts);
    if (!flow || flow.providerId !== id) return c.json({ error: 'login_expired' }, 400);
    if (flow.test) return finishTest(c, flow, paths.callback);
    const provider = providerById(id);
    if (!provider) return c.json({ error: 'login_expired' }, 400);

    // Rebuild the URL as the browser saw it (we may be behind a proxy).
    const callbackUrl = new URL(`${config.publicUrl}${paths.callback}${new URL(c.req.url).search}`);
    let claims: Awaited<ReturnType<OidcProvider['complete']>>;
    try {
      claims = await provider.complete(callbackUrl, flow);
    } catch (err) {
      log.error(`OIDC login failed (${provider.displayName})`, err);
      return flow.linkUserId ? linkResult(c, flow.returnTo, 'failed') : c.json({ error: 'oidc_failed' }, 401);
    }
    // Turned off or changed on the Sign-in screen while the provider was answering: the
    // answer no longer counts (Codex adversarial review 2026-12-10).
    const still = providerById(id);
    if (!still || !(deps.signIn ? deps.signIn.sameProvider(still, provider) : still === provider)) {
      return flow.linkUserId ? linkResult(c, flow.returnTo, 'failed') : c.json({ error: 'login_expired' }, 400);
    }

    const db = deps.getDb();
    if (!db) return c.json({ error: 'starting' }, 503);

    // Linking: only for the same person, still signed in, who started it.
    if (flow.linkUserId) {
      const user = c.get('user');
      if (!user || user.id !== flow.linkUserId || c.get('apiToken')) {
        return linkResult(c, flow.returnTo, 'failed');
      }
      try {
        const done = whileSignedIn(c, db, user.id, () =>
          addSignInMethod(db, user.id, {
            provider: 'oidc',
            issuer: claims.issuer,
            subject: claims.subject,
            passwordHash: null,
          }),
        );
        if (done === SIGNED_OUT) return linkResult(c, flow.returnTo, 'failed');
        if (done === 'added') log.info(`"${user.displayName}" linked ${provider.displayName}`);
        return linkResult(c, flow.returnTo, done === 'added' ? 'ok' : 'already');
      } catch (err) {
        if (err instanceof AccountRuleError && err.code === 'in_use') return linkResult(c, flow.returnTo, 'in_use');
        if (err instanceof AccountRuleError && err.code === 'must_change_password') {
          return linkResult(c, flow.returnTo, 'change_password_first');
        }
        // Any other account rule (turned off meanwhile...): nothing was linked.
        if (err instanceof AccountRuleError) return linkResult(c, flow.returnTo, 'failed');
        throw err;
      }
    }

    const found = findUserByIdentity(db, 'oidc', claims.issuer, claims.subject);
    if (found) {
      startSession(c, db, found.user, 'oidc');
      return c.redirect(flow.returnTo, 302);
    }
    if (setupNeeded(db, !!deps.demo)) {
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
    if (flow.returnTo.startsWith('/invite/')) {
      const id = pendingInvites.put({
        provider: 'oidc',
        issuer: claims.issuer,
        subject: claims.subject,
        displayName: claims.name,
        email: claims.email,
      });
      setCookie(c, INVITE_PENDING, id, { ...cookieOpts, maxAge: 10 * 60 });
      return c.redirect(flow.returnTo, 302);
    }
    // No account: if passwords are on, offer to link it to theirs on the login page.
    if (live().modes.includes('local')) {
      const id = pendingLinks.put({
        provider: 'oidc',
        issuer: claims.issuer,
        subject: claims.subject,
        displayName: claims.name,
        email: claims.email,
        providerName: provider.displayName,
      });
      setCookie(c, LINK_PENDING, id, { ...cookieOpts, maxAge: 10 * 60 });
      return c.redirect(flow.returnTo, 302);
    }
    log.info(`OIDC login refused: ${claims.subject} at ${claims.issuer} has no RailTally account`);
    return c.json({ error: 'not_invited' }, 403);
  };

  routes.get(oidcPaths(STORED_PROVIDER_ID).login, (c) => oidcLogin(c, STORED_PROVIDER_ID));
  routes.get(oidcPaths(STORED_PROVIDER_ID).callback, (c) => oidcCallback(c, STORED_PROVIDER_ID));
  routes.get('/auth/oidc/:id/login', (c) => oidcLogin(c, c.req.param('id')));
  routes.get('/auth/oidc/:id/callback', (c) => oidcCallback(c, c.req.param('id')));

  // --- Sign-in screen: Test sign-in (data-model §13 2026-12-10) ---------------------------
  // Runs a full single sign-on round trip with the saved details before they can be offered.
  // Success records which details passed and links that account to the administrator, so they
  // can turn passwords off without locking themselves out.

  /** Back to the Sign-in screen it started from, with the outcome for the page to show. */
  const testBack = (c: Context, returnTo: string, result: string) =>
    c.redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}ssotest=${result}`, 302);

  routes.post('/api/admin/sign-in/test', requireInteractive, async (c) => {
    const user = c.get('user');
    if (!user?.isInstanceAdmin) return c.json({ error: 'forbidden', ...say('server.signIn.adminsOnly') }, 403);
    const sso = deps.signIn && !deps.signIn.fromEnv.methods ? deps.signIn.stored()?.sso : null;
    const provider = sso ? deps.signIn?.storedProvider() : null;
    if (!sso || !provider) return c.json({ error: 'not_found', ...say('server.signIn.nothingToTest') }, 404);
    const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const returnTo = safeReturnTo(typeof body.returnTo === 'string' ? body.returnTo : undefined);
    try {
      return c.json({
        redirectTo: await beginOidc(c, provider, returnTo, user.id, ssoFingerprint(sso, config.publicUrl)),
      });
    } catch (err) {
      log.error(`Single sign-on test could not start for ${provider.displayName}`, err);
      return c.json(
        { error: 'oidc_unavailable', ...say('server.routes.providerDown', { provider: provider.displayName }) },
        502,
      );
    }
  });

  const finishTest = async (c: Context, flow: LoginFlow, callbackPath: string) => {
    const user = c.get('user');
    const db = deps.getDb();
    const sso = deps.signIn && !deps.signIn.fromEnv.methods ? deps.signIn.stored()?.sso : null;
    const provider = sso ? deps.signIn?.storedProvider() : null;
    // Only the administrator who started it, still signed in, with the same details as then.
    if (
      !db ||
      !user?.isInstanceAdmin ||
      user.id !== flow.linkUserId ||
      c.get('apiToken') ||
      !sso ||
      !provider ||
      ssoFingerprint(sso, config.publicUrl) !== flow.test
    ) {
      return testBack(c, flow.returnTo, 'failed');
    }
    let claims: Awaited<ReturnType<OidcProvider['complete']>>;
    try {
      claims = await provider.complete(new URL(`${config.publicUrl}${callbackPath}${new URL(c.req.url).search}`), flow);
    } catch (err) {
      log.error(`Single sign-on test failed (${provider.displayName})`, err);
      return testBack(c, flow.returnTo, 'failed');
    }
    // The provider must be the one configured: an issuer URL pasted with
    // /.well-known/openid-configuration discovers fine but names itself differently, and a link
    // under that other name would never count as a way in (Antigravity review 2026-12-10).
    if (!sameIssuer(sso.issuer, claims.issuer)) {
      log.info(`Single sign-on test: the provider calls itself ${claims.issuer}, not ${sso.issuer}`);
      return testBack(c, flow.returnTo, 'issuer');
    }
    const tested = flow.test as string;
    // One write, checked again inside it: still this administrator, still these details
    // (Antigravity review 2026-12-10: an administrator demoted meanwhile must not mark a test).
    const result = db.transaction(
      () => {
        const me = signedInAs(c, db);
        if (!me || me.id !== user.id || me.mustChangePassword || !me.isInstanceAdmin) return 'failed';
        const current = getInstallSetting(db, 'signin');
        if (!current.sso || ssoFingerprint(current.sso, config.publicUrl) !== tested) return 'failed';
        setInstallSetting(db, 'signin', { ...current, sso: { ...current.sso, tested } });
        try {
          addSignInMethod(db, user.id, {
            provider: 'oidc',
            issuer: claims.issuer,
            subject: claims.subject,
            passwordHash: null,
          });
          return 'ok';
        } catch (err) {
          // The test passed; only linking didn't (someone else has that account, or a rule).
          if (!(err instanceof AccountRuleError)) throw err;
          return err.code === 'in_use' ? 'in_use' : 'not_linked';
        }
      },
      { behavior: 'immediate' },
    );
    log.info(`Administrator "${user.displayName}" tested single sign-on with ${provider.displayName}: ${result}`);
    return testBack(c, flow.returnTo, result);
  };

  return { identify, passwordChangeGate, requireUser, requireInteractive, requireScope, routes };
}
