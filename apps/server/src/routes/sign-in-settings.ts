// Settings → Admin → Sign-in (data-model §13 2026-12-10): password sign-in on or off, how long a
// sign-in lasts, and one single sign-on provider. Instance administrators with a browser login
// only. Environment variables win: parts they set are refused here and shown locked.
// Test sign-in itself lives with the other single sign-on routes (auth/routes.ts).

import { getInstallSetting, type SignInSettingsValue, setInstallSetting } from '@railtally/core';
import type { Db } from '@railtally/db';
import { Hono, type MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { activeUser } from '../auth/accounts.ts';
import { oidcPaths, sameIssuer } from '../auth/oidc.ts';
import type { AuthEnv } from '../auth/routes.ts';
import {
  canStillSignIn,
  type SignInSettings,
  STORED_PROVIDER_ID,
  ssoFingerprint,
  storedModes,
} from '../auth/sign-in-settings.ts';
import type { Logger } from '../logger.ts';
import { say } from '../say.ts';

const DEFAULT_SCOPES = 'openid profile email';

/** The issuer from a pasted discovery address (…/.well-known/openid-configuration). */
const wellKnown = (url: string) => url.replace(/\/\.well-known\/openid-configuration\/?$/, '');

const Body = z.strictObject({
  password: z.boolean().optional(),
  sessionDays: z.number().int().min(1).max(365).optional(),
  sso: z
    .strictObject({
      name: z.string().trim().min(1).max(60),
      issuer: z.url().max(500),
      clientId: z.string().trim().min(1).max(300),
      /** Left out (or empty) keeps the saved secret. */
      clientSecret: z.string().max(2000).optional(),
      /** A public client signs in with PKCE alone and has no secret. */
      publicClient: z.boolean(),
      scopes: z.string().trim().min(1).max(300).optional(),
    })
    .nullable()
    .optional(),
  ssoEnabled: z.boolean().optional(),
  /** Open without signing in, as this account; null = everyone signs in. */
  openAs: z.string().min(1).max(64).nullable().optional(),
});

export function signInSettingsRoutes(opts: {
  getDb: () => Db | null;
  signIn: SignInSettings;
  publicUrl: string;
  log: Logger;
  /** The desktop app: opening without sign-in applies to its own window only. */
  desktop?: () => boolean;
  /** The public demo: never opens without signing in. */
  demo?: boolean;
}) {
  const { signIn, log } = opts;
  const routes = new Hono<AuthEnv>();
  const admin: MiddlewareHandler<AuthEnv> = async (c, next) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'unauthenticated' }, 401);
    if (c.get('apiToken')) return c.json({ error: 'forbidden', reason: 'settings need a browser login' }, 403);
    if (!user.isInstanceAdmin) return c.json({ error: 'forbidden', ...say('server.signIn.adminsOnly') }, 403);
    if (!opts.getDb()) return c.json({ error: 'starting' }, 503);
    return next();
  };
  const db = () => opts.getDb() as Db;
  /**
   * The account it opens as here, or null: a choice made for the other kind of install (a desktop
   * backup restored onto a server, or the other way round) doesn't count.
   */
  const openAsNow = (): string | null => {
    const stored = getInstallSetting(db(), 'signin.open_as');
    return stored && stored.scope === (opts.desktop?.() ? 'app' : 'network') ? stored.userId : null;
  };

  const current = () => {
    const live = signIn.now();
    const openAsId = openAsNow();
    const openAsUser = openAsId ? activeUser(db(), openAsId) : null;
    const sso = signIn.fromEnv.methods ? null : getInstallSetting(db(), 'signin').sso;
    return {
      fromEnv: signIn.fromEnv,
      password: live.modes.includes('local'),
      sessionDays: live.sessionDays,
      // Set in the environment: names only, never their details.
      envProviders: signIn.fromEnv.methods ? live.oidc.map((p) => p.displayName) : [],
      proxySignIn: live.modes.includes('trusted_header'),
      sso: sso
        ? {
            name: sso.name,
            issuer: sso.issuer,
            clientId: sso.clientId,
            // The secret never goes back to the browser.
            hasSecret: sso.clientSecret !== '',
            publicClient: sso.tokenAuth === 'none',
            scopes: sso.scopes,
            enabled: sso.enabled,
            tested: sso.tested === ssoFingerprint(sso, opts.publicUrl),
          }
        : null,
      // Register this with the identity provider.
      callbackUrl: `${opts.publicUrl}${oidcPaths(STORED_PROVIDER_ID).callback}`,
      openAs: openAsUser ? { userId: openAsUser.id, displayName: openAsUser.displayName } : null,
      // Where opening without sign-in applies: this app's window, or every browser on the network.
      openAsScope: opts.desktop?.() ? ('app' as const) : ('network' as const),
      openAsAvailable: !opts.demo,
    };
  };

  routes.get('/api/admin/sign-in', admin, (c) => c.json(current()));

  routes.put('/api/admin/sign-in', admin, async (c) => {
    const parsed = Body.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        {
          error: 'validation_failed',
          fields: z.flattenError(parsed.error).fieldErrors,
          ...say('server.signIn.checkFields'),
        },
        400,
      );
    }
    const body = parsed.data;
    const user = c.get('user');
    if (!user) return c.json({ error: 'unauthenticated' }, 401);
    // Checked now, saved only once the whole request is known to be fine (Codex adversarial
    // review 2026-12-10: a refused save must change nothing).
    const scope = opts.desktop?.() ? ('app' as const) : ('network' as const);
    let openAsNext = openAsNow();
    if (body.openAs !== undefined) {
      if (opts.demo) return c.json({ error: 'forbidden', ...say('server.signIn.openAsDemo') }, 403);
      const target = body.openAs === null ? null : activeUser(db(), body.openAs);
      if (body.openAs !== null && !target) {
        return c.json({ error: 'validation_failed', ...say('server.signIn.openAsNoAccount') }, 400);
      }
      // An account that must pick its own password first would open on that page, for everyone.
      if (target?.mustChangePassword) {
        return c.json({ error: 'validation_failed', ...say('server.signIn.openAsTemporary') }, 400);
      }
      openAsNext = body.openAs;
    }
    const methodsTouched = body.password !== undefined || body.sso !== undefined || body.ssoEnabled !== undefined;
    if ((methodsTouched && signIn.fromEnv.methods) || (body.sessionDays !== undefined && signIn.fromEnv.sessionDays)) {
      return c.json({ error: 'locked', ...say('server.signIn.setByEnvironment') }, 409);
    }

    const before = getInstallSetting(db(), 'signin');
    const next: SignInSettingsValue = { ...before };
    if (body.password !== undefined) next.password = body.password;
    if (body.sessionDays !== undefined) next.sessionDays = body.sessionDays;
    if (body.sso === null) next.sso = null;
    else if (body.sso) {
      // The saved secret is kept only for the same client at the same provider: never sent to
      // a different issuer (Codex adversarial review 2026-12-10).
      const sameClient =
        before.sso !== null &&
        sameIssuer(before.sso.issuer, wellKnown(body.sso.issuer)) &&
        before.sso.clientId === body.sso.clientId;
      const kept = sameClient && before.sso?.tokenAuth !== 'none' ? (before.sso?.clientSecret ?? '') : '';
      const secret = body.sso.publicClient ? '' : body.sso.clientSecret || kept;
      if (!body.sso.publicClient && !secret) {
        return c.json(
          {
            error: 'validation_failed',
            fields: { clientSecret: ['required unless it is a public client'] },
            ...say('server.signIn.secretNeeded'),
          },
          400,
        );
      }
      const details = {
        name: body.sso.name,
        // People often paste the discovery address; the issuer is the part before it.
        issuer: wellKnown(body.sso.issuer),
        clientId: body.sso.clientId,
        clientSecret: secret,
        scopes: body.sso.scopes ?? before.sso?.scopes ?? DEFAULT_SCOPES,
        tokenAuth: body.sso.publicClient
          ? ('none' as const)
          : before.sso && before.sso.tokenAuth !== 'none'
            ? before.sso.tokenAuth
            : ('client_secret_basic' as const),
      };
      const fingerprint = ssoFingerprint(details, opts.publicUrl);
      next.sso = {
        ...details,
        enabled: before.sso?.enabled ?? false,
        // Changed details need a new test.
        tested: before.sso?.tested === fingerprint ? fingerprint : null,
      };
    }
    if (body.ssoEnabled !== undefined) {
      if (!next.sso) return c.json({ error: 'validation_failed', ...say('server.signIn.noProvider') }, 400);
      next.sso = { ...next.sso, enabled: body.ssoEnabled };
    }
    // Only a save that touches single sign-on needs a current test: one whose test went stale
    // (a new public address) isn't offered anyway, and mustn't block saving the session length
    // (Codex review of c23e1ce).
    // Turning passwords off leans on single sign-on too (Codex review of c7e3115).
    const touchesSso = body.sso !== undefined || body.ssoEnabled === true || body.password === false;
    if (touchesSso && next.sso?.enabled && next.sso.tested !== ssoFingerprint(next.sso, opts.publicUrl)) {
      return c.json({ error: 'test_first', ...say('server.signIn.testFirst') }, 400);
    }
    if (storedModes(next).length === 0) {
      return c.json({ error: 'no_method', ...say('server.signIn.noMethod') }, 400);
    }
    // Never locked out: whoever saves must still have a way in afterwards. Opening without
    // signing in as them counts, so moving it to another account (or off) needs another way in
    // (Codex adversarial review 2026-12-10).
    const openAsChanged = openAsNext !== openAsNow();
    const after = signIn.fromEnv.methods ? signIn.now() : signIn.resolve(next);
    if (openAsNext !== user.id && (openAsChanged || !signIn.fromEnv.methods) && !canStillSignIn(db(), user.id, after)) {
      return c.json(
        { error: 'locked_out', ...say(openAsChanged ? 'server.signIn.openAsLockedOut' : 'server.signIn.lockedOut') },
        400,
      );
    }
    const methodsSaved = methodsTouched || body.sessionDays !== undefined;
    db().transaction(() => {
      if (methodsSaved) setInstallSetting(db(), 'signin', next);
      if (openAsChanged) {
        setInstallSetting(db(), 'signin.open_as', openAsNext ? { userId: openAsNext, scope } : null);
      }
    });
    if (methodsSaved) {
      log.info(
        `Administrator "${user.displayName}" changed sign-in: passwords ${next.password ? 'on' : 'off'}, ` +
          `single sign-on ${next.sso ? (next.sso.enabled ? `on (${next.sso.name})` : 'set up, off') : 'not set up'}, ` +
          `sign-ins last ${next.sessionDays} days`,
      );
    }
    if (openAsChanged) {
      log.info(
        openAsNext
          ? `Administrator "${user.displayName}" turned on opening without sign-in, as ` +
              `"${activeUser(db(), openAsNext)?.displayName}"` +
              (opts.desktop?.() ? ' (desktop app window only)' : ' (anyone who can reach this server)')
          : `Administrator "${user.displayName}" turned off opening without sign-in`,
      );
    }
    return c.json(current());
  });

  return routes;
}
