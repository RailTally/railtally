// adminCanSignIn: would some administrator in a restored database get in on this install?
// (pre-beta review, 2026-12-10)

import { setInstallSetting } from '@railtally/core';
import { userIdentities, users } from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { DEFAULT_AUTH } from '../src/app.ts';
import type { OidcProvider } from '../src/auth/oidc.ts';
import { adminCanSignIn } from '../src/auth/restore-check.ts';
import { createSignInSettings, ssoFingerprint } from '../src/auth/sign-in-settings.ts';
import type { AuthConfig, AuthMode } from '../src/config.ts';
import { migratedDb } from './helpers.ts';

const URL = DEFAULT_AUTH.publicUrl;

const provider = (issuer: string) => ({ id: 'default', issuer, displayName: 'SSO' }) as unknown as OidcProvider;

function signIn(modes: AuthMode[], oidc: OidcProvider[] = []) {
  const config: AuthConfig = { ...DEFAULT_AUTH, modes };
  return createSignInSettings({ config, envOidc: oidc, getDb: () => null, makeProvider: () => provider('x') });
}

function withAdmin(identity?: { provider: AuthMode; issuer?: string; passwordHash?: string | null }) {
  const db = migratedDb();
  const user = db.insert(users).values({ displayName: 'Ann', isInstanceAdmin: true }).returning().get();
  if (identity) {
    db.insert(userIdentities)
      .values({
        userId: user.id,
        provider: identity.provider,
        issuer: identity.issuer ?? '',
        subject: 'ann',
        passwordHash: identity.passwordHash ?? null,
      })
      .run();
  }
  return { db, userId: user.id };
}

describe('adminCanSignIn', () => {
  it('needs an active administrator with a password, when passwords are on', () => {
    const { db, userId } = withAdmin({ provider: 'local', passwordHash: 'hash' });
    expect(adminCanSignIn(db, { signIn: signIn(['local']), openAsScope: 'network', publicUrl: URL })).toBe(true);
    // Passwords off here (single sign-on only): that password is no way in.
    expect(adminCanSignIn(db, { signIn: signIn(['oidc']), openAsScope: 'network', publicUrl: URL })).toBe(false);
    db.update(users).set({ disabledAt: Date.now() }).where(eq(users.id, userId)).run();
    expect(adminCanSignIn(db, { signIn: signIn(['local']), openAsScope: 'network', publicUrl: URL })).toBe(false);
  });

  it('counts single sign-on only for a provider this install has', () => {
    const { db } = withAdmin({ provider: 'oidc', issuer: 'https://id.example.com' });
    const ours = signIn(['oidc'], [provider('https://id.example.com/')]);
    expect(adminCanSignIn(db, { signIn: ours, openAsScope: 'network', publicUrl: URL })).toBe(true);
    const other = signIn(['oidc'], [provider('https://other.example.com')]);
    expect(adminCanSignIn(db, { signIn: other, openAsScope: 'network', publicUrl: URL })).toBe(false);
  });

  it("doesn't count single sign-on the archive set up but this install hasn't (Codex adversarial review of c646306)", () => {
    const { db } = withAdmin({ provider: 'oidc', issuer: 'https://id.example.com' });
    const details = {
      name: 'SSO',
      issuer: 'https://id.example.com',
      clientId: 'railtally',
      clientSecret: 's',
      scopes: 'openid',
      tokenAuth: 'client_secret_basic' as const,
    };
    const sso = { ...details, enabled: true, tested: ssoFingerprint(details, URL) };
    // The archive turned single sign-on on (tested at its old address) and passwords off.
    setInstallSetting(db, 'signin', { password: false, sessionDays: 30, sso });
    const here = migratedDb(); // this install: passwords only
    const settings = (current: typeof here) =>
      createSignInSettings({
        config: { ...DEFAULT_AUTH, fromEnv: { methods: false, sessionDays: false } },
        envOidc: [],
        getDb: () => current,
        makeProvider: (cfg) => provider(cfg.issuer),
      });
    expect(adminCanSignIn(db, { signIn: settings(here), openAsScope: 'network', publicUrl: URL })).toBe(false);
    // Set up and tested here with the same details: it counts, even switched off here (the
    // restored settings turn it on).
    setInstallSetting(here, 'signin', { password: true, sessionDays: 30, sso: { ...sso, enabled: false } });
    expect(adminCanSignIn(db, { signIn: settings(here), openAsScope: 'network', publicUrl: URL })).toBe(true);
    setInstallSetting(here, 'signin', { password: true, sessionDays: 30, sso });
    expect(adminCanSignIn(db, { signIn: settings(here), openAsScope: 'network', publicUrl: URL })).toBe(true);
    // A test mark made at another address (another install's archive restored here): no.
    const elsewhere = { ...sso, enabled: false, tested: ssoFingerprint(details, 'https://old.example.com') };
    setInstallSetting(here, 'signin', { password: true, sessionDays: 30, sso: elsewhere });
    expect(adminCanSignIn(db, { signIn: settings(here), openAsScope: 'network', publicUrl: URL })).toBe(false);
    // Stored here but not tested here: no.
    setInstallSetting(here, 'signin', { password: true, sessionDays: 30, sso: { ...sso, tested: null } });
    expect(adminCanSignIn(db, { signIn: settings(here), openAsScope: 'network', publicUrl: URL })).toBe(false);
  });

  it('counts a proxy sign-in only when the proxy header is on', () => {
    const { db } = withAdmin({ provider: 'trusted_header' });
    expect(adminCanSignIn(db, { signIn: signIn(['trusted_header']), openAsScope: 'network', publicUrl: URL })).toBe(
      true,
    );
    expect(adminCanSignIn(db, { signIn: signIn(['local']), openAsScope: 'network', publicUrl: URL })).toBe(false);
  });

  it('counts opening without signing in only where that kind works (desktop app or network)', () => {
    const { db, userId } = withAdmin();
    expect(adminCanSignIn(db, { signIn: signIn(['local']), openAsScope: 'network', publicUrl: URL })).toBe(false);
    setInstallSetting(db, 'signin.open_as', { userId, scope: 'app' });
    expect(adminCanSignIn(db, { signIn: signIn(['local']), openAsScope: 'app', publicUrl: URL })).toBe(true);
    // A Windows app's backup restored on Docker: the window's setting does nothing there.
    expect(adminCanSignIn(db, { signIn: signIn(['local']), openAsScope: 'network', publicUrl: URL })).toBe(false);
    expect(adminCanSignIn(db, { signIn: signIn(['local']), openAsScope: null, publicUrl: URL })).toBe(false);
  });

  it('is false with no administrator at all', () => {
    const db = migratedDb();
    db.insert(users).values({ displayName: 'Bo', isInstanceAdmin: false }).run();
    expect(adminCanSignIn(db, { signIn: signIn(['local']), openAsScope: 'network', publicUrl: URL })).toBe(false);
  });
});
