// Sign-in settings that can change while RailTally runs (Settings → Admin → Sign-in,
// data-model §13 2026-12-10). Environment variables always win: where they set sign-in methods
// or the session length, the stored setting is ignored for that part and the screen shows it
// locked. Proxy (trusted header) sign-in and the public address are environment-only.

import { createHash } from 'node:crypto';
import { getInstallSetting, type SignInSettingsValue, type StoredSsoValue } from '@railtally/core';
import type { Db } from '@railtally/db';
import type { AuthConfig, AuthMode, OidcConfig } from '../config.ts';
import { listSignInMethods, passwordHashOf } from './accounts.ts';
import { type OidcProvider, sameIssuer } from './oidc.ts';

/** The stored provider keeps the original callback address, /auth/oidc/callback. */
export const STORED_PROVIDER_ID = 'default';

/** What sign-in looks like right now. */
export interface SignInNow {
  modes: AuthMode[];
  sessionDays: number;
  /** Single sign-on providers, in sign-in page order. */
  oidc: OidcProvider[];
}

/**
 * Hash of what a test proves: the provider's details and this install's public address (the
 * provider must accept its sign-in address). A change to either needs a new test, so a test mark
 * from another install (a restored archive) never counts here (Codex review of a7b442f).
 */
export function ssoFingerprint(
  sso: Pick<StoredSsoValue, 'issuer' | 'clientId' | 'clientSecret' | 'scopes' | 'tokenAuth'>,
  publicUrl: string,
) {
  return createHash('sha256')
    .update(JSON.stringify([sso.issuer, sso.clientId, sso.clientSecret, sso.scopes, sso.tokenAuth, publicUrl]))
    .digest('base64url');
}

export function storedOidcConfig(sso: StoredSsoValue): OidcConfig {
  return {
    id: STORED_PROVIDER_ID,
    issuer: sso.issuer,
    clientId: sso.clientId,
    clientSecret: sso.clientSecret,
    scopes: sso.scopes,
    tokenAuth: sso.tokenAuth,
    displayName: sso.name,
  };
}

/** Sign-in methods a stored setting turns on (never none: an empty list falls back to passwords). */
export function storedModes(value: SignInSettingsValue): AuthMode[] {
  const modes: AuthMode[] = [];
  if (value.password) modes.push('local');
  if (value.sso?.enabled) modes.push('oidc');
  return modes;
}

export type SignInSettings = ReturnType<typeof createSignInSettings>;

export function createSignInSettings(opts: {
  config: AuthConfig;
  /** Providers from environment variables. */
  envOidc: OidcProvider[];
  getDb: () => Db | null;
  makeProvider: (cfg: OidcConfig) => OidcProvider;
}) {
  const { config } = opts;
  // Hand-built configs (tests) don't say: then everything comes from them, as before.
  const fromEnv = config.fromEnv ?? { methods: true, sessionDays: true };
  // One provider object per set of details, so its discovery result is kept between requests.
  let cached: { key: string; provider: OidcProvider } | null = null;
  // Which sign-in details each stored provider was built from (a new button name makes a new
  // object with the same details).
  const detailsOf = new WeakMap<OidcProvider, string>();

  const providerFor = (sso: StoredSsoValue): OidcProvider => {
    const key = `${ssoFingerprint(sso, config.publicUrl)}|${sso.name}`;
    if (cached?.key !== key) {
      cached = { key, provider: opts.makeProvider(storedOidcConfig(sso)) };
      detailsOf.set(cached.provider, ssoFingerprint(sso, config.publicUrl));
    }
    return cached.provider;
  };

  const stored = (): SignInSettingsValue | null => {
    if (fromEnv.methods && fromEnv.sessionDays) return null;
    const db = opts.getDb();
    return db ? getInstallSetting(db, 'signin') : null;
  };

  /** Sign-in as a stored value would make it (used to check a change before saving it). */
  const resolve = (value: SignInSettingsValue | null): SignInNow => {
    let modes = config.modes;
    let oidc = opts.envOidc;
    if (!fromEnv.methods && value) {
      const chosen = storedModes(value);
      // Never no way in: a broken or empty value means passwords, as on a fresh install.
      modes = chosen.length ? chosen : ['local'];
      // Offered only when on and tested with exactly these details (checked again here, in case
      // the stored value came from somewhere else, e.g. a hand-edited database).
      const sso =
        value.sso?.enabled && value.sso.tested === ssoFingerprint(value.sso, config.publicUrl) ? value.sso : null;
      oidc = sso ? [providerFor(sso)] : [];
      if (!sso) modes = modes.filter((m) => m !== 'oidc');
      if (!modes.length) modes = ['local'];
    }
    const sessionDays = !fromEnv.sessionDays && value ? value.sessionDays : config.sessionDays;
    return { modes, sessionDays, oidc };
  };

  return {
    fromEnv,
    now: (): SignInNow => resolve(stored()),
    resolve,
    stored,
    /** Same provider for a sign-in in progress: the same object, or built from the same details. */
    sameProvider: (a: OidcProvider, b: OidcProvider): boolean =>
      a === b || (detailsOf.has(a) && detailsOf.get(a) === detailsOf.get(b)),
    /** The stored provider, offered or not (Test sign-in uses it before it's turned on). */
    storedProvider: (): OidcProvider | null => {
      const sso = stored()?.sso;
      return sso ? providerFor(sso) : null;
    },
  };
}

/**
 * Whether this person could still sign in with `next`: a password while passwords are on, or a
 * linked single sign-on account at a provider that's offered. Proxy sign-in counts while on.
 */
export function canStillSignIn(db: Db, userId: string, next: SignInNow): boolean {
  const hasPassword = passwordHashOf(db, userId) !== null;
  return listSignInMethods(db, userId).some((m) => {
    if (m.provider === 'local') return next.modes.includes('local') && hasPassword;
    if (m.provider === 'oidc')
      return next.modes.includes('oidc') && next.oidc.some((p) => sameIssuer(p.issuer, m.issuer));
    return next.modes.includes('trusted_header');
  });
}
