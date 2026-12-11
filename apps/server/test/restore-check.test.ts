// A restore and sign-in (pre-beta review, 2026-12-10): adminCanSignIn (would some administrator
// in a restored database get in here?) and readAccess/applyAccess (the install's sign-in
// settings and ways in, kept across the restore).

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getInstallSetting, setInstallSetting } from '@railtally/core';
import { type Db, openDatabase, runMigrations } from '@railtally/db';
import { apiTokens, collections, invites, memberships, sessions, userIdentities, users } from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_AUTH } from '../src/app.ts';
import type { OidcProvider } from '../src/auth/oidc.ts';
import { adminCanSignIn, applyAccess, readAccess } from '../src/auth/restore-check.ts';
import { createSignInSettings, ssoFingerprint } from '../src/auth/sign-in-settings.ts';
import type { AuthConfig, AuthMode } from '../src/config.ts';
import { migratedDb } from './helpers.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

const provider = (issuer: string) => ({ id: 'default', issuer, displayName: 'SSO' }) as unknown as OidcProvider;

/** Sign-in from the environment (as tests usually have it), and this install's database. */
function here(modes: AuthMode[], oidc: OidcProvider[] = []) {
  const config: AuthConfig = { ...DEFAULT_AUTH, modes };
  const current = migratedDb();
  return {
    current,
    signIn: createSignInSettings({ config, envOidc: oidc, getDb: () => current, makeProvider: () => provider('x') }),
  };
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

const can = (db: Db, h: ReturnType<typeof here>, openAsScope: 'app' | 'network' | null = 'network') =>
  adminCanSignIn(db, { ...h, openAsScope });

describe('adminCanSignIn', () => {
  it('needs an active administrator with a password, when passwords are on here', () => {
    const { db, userId } = withAdmin({ provider: 'local', passwordHash: 'hash' });
    expect(can(db, here(['local']))).toBe(true);
    // Passwords off here (single sign-on only): that password is no way in.
    expect(can(db, here(['oidc']))).toBe(false);
    db.update(users).set({ disabledAt: Date.now() }).where(eq(users.id, userId)).run();
    expect(can(db, here(['local']))).toBe(false);
  });

  it("goes by this install's sign-in, not the archive's (the restore keeps this install's)", () => {
    const { db } = withAdmin({ provider: 'local', passwordHash: 'hash' });
    // The archive turned passwords off; here they're on, and stay on after the restore.
    setInstallSetting(db, 'signin', { password: false, sessionDays: 30, sso: null });
    const base = here(['local']);
    const h = {
      ...base,
      signIn: createSignInSettings({
        config: { ...DEFAULT_AUTH, fromEnv: { methods: false, sessionDays: false } },
        envOidc: [],
        getDb: () => base.current,
        makeProvider: () => provider('x'),
      }),
    };
    expect(can(db, h)).toBe(true);
  });

  it('counts single sign-on only through a provider offered here (Codex adversarial review of c646306)', () => {
    const { db } = withAdmin({ provider: 'oidc', issuer: 'https://id.example.com' });
    expect(can(db, here(['oidc'], [provider('https://id.example.com/')]))).toBe(true);
    expect(can(db, here(['oidc'], [provider('https://other.example.com')]))).toBe(false);
    // Set up on the Sign-in screen here, tested here, and on: it counts; tested elsewhere: no.
    const details = {
      name: 'SSO',
      issuer: 'https://id.example.com',
      clientId: 'railtally',
      clientSecret: 's',
      scopes: 'openid',
      tokenAuth: 'client_secret_basic' as const,
    };
    const stored = (tested: string) => {
      const current = migratedDb();
      setInstallSetting(current, 'signin', {
        password: true,
        sessionDays: 30,
        sso: { ...details, enabled: true, tested },
      });
      return {
        current,
        signIn: createSignInSettings({
          config: { ...DEFAULT_AUTH, fromEnv: { methods: false, sessionDays: false } },
          envOidc: [],
          getDb: () => current,
          makeProvider: (cfg) => provider(cfg.issuer),
        }),
      };
    };
    expect(can(db, stored(ssoFingerprint(details, DEFAULT_AUTH.publicUrl)))).toBe(true);
    expect(can(db, stored(ssoFingerprint(details, 'https://old.example.com')))).toBe(false);
  });

  it('counts a proxy sign-in only when the proxy header is on', () => {
    const { db } = withAdmin({ provider: 'trusted_header' });
    expect(can(db, here(['trusted_header']))).toBe(true);
    expect(can(db, here(['local']))).toBe(false);
  });

  it("counts this install's opening without signing in, for an administrator the archive has", () => {
    const { db, userId } = withAdmin();
    const h = here(['local']);
    expect(can(db, h)).toBe(false);
    // The archive's own setting doesn't count: this install's does.
    setInstallSetting(db, 'signin.open_as', { userId, scope: 'network' });
    expect(can(db, h)).toBe(false);
    setInstallSetting(h.current, 'signin.open_as', { userId, scope: 'app' });
    expect(can(db, h, 'app')).toBe(true);
    // A Windows app's setting on Docker does nothing.
    expect(can(db, h, 'network')).toBe(false);
    expect(can(db, h, null)).toBe(false);
  });

  it('is false with no administrator at all', () => {
    const db = migratedDb();
    db.insert(users).values({ displayName: 'Bo', isInstanceAdmin: false }).run();
    expect(can(db, here(['local']))).toBe(false);
  });
});

describe('readAccess / applyAccess', () => {
  it("keeps this install's sign-in settings and only ways in that work here now", () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-access-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const archived = openDatabase(join(dir, 'archive.sqlite'));
    runMigrations(archived, { backupDir: null });
    const live = migratedDb();
    const now = Date.now();
    // Same people and collection in both (the archive is this install, earlier).
    for (const db of [archived, live]) {
      for (const [id, name] of [
        ['u-ann', 'Ann'],
        ['u-bo', 'Bo'],
      ] as const)
        db.insert(users)
          .values({ id, displayName: name, isInstanceAdmin: id === 'u-ann' })
          .run();
      db.insert(collections).values({ id: 'c1', name: 'Trains', baseCurrency: 'USD' }).run();
      db.insert(memberships).values({ collectionId: 'c1', userId: 'u-ann', role: 'owner' }).run();
      db.insert(memberships).values({ collectionId: 'c1', userId: 'u-bo', role: 'editor' }).run();
      const token = (id: string, user: string) =>
        db
          .insert(apiTokens)
          .values({
            id,
            collectionId: 'c1',
            userId: user,
            name: id,
            tokenPrefix: 'rt',
            tokenHash: id,
            scopes: ['read'],
          })
          .run();
      token('t-kept', 'u-ann');
      token('t-revoked', 'u-ann');
      token('t-bo', 'u-bo');
      db.insert(invites)
        .values({
          id: 'i-used',
          collectionId: 'c1',
          role: 'viewer',
          tokenHash: 'i-used',
          createdBy: 'u-ann',
          expiresAt: now + 1e6,
        })
        .run();
      db.insert(sessions)
        .values({
          id: 's-old',
          userId: 'u-bo',
          tokenHash: 's-old',
          method: 'local',
          lastSeenAt: now,
          expiresAt: now + 1e6,
        })
        .run();
    }
    setInstallSetting(archived, 'signin.open_as', { userId: 'u-ann', scope: 'network' });
    // Since the archive: a token revoked, Bo removed from the collection, the invite used, Bo
    // signed out, Ann signed in again, Bo disabled with a session left behind.
    live.update(apiTokens).set({ revokedAt: now }).where(eq(apiTokens.id, 't-revoked')).run();
    live.delete(memberships).where(eq(memberships.userId, 'u-bo')).run();
    live.update(invites).set({ usedAt: now, usedBy: 'u-ann' }).where(eq(invites.id, 'i-used')).run();
    live.delete(sessions).run();
    live
      .insert(sessions)
      .values({
        id: 's-ann',
        userId: 'u-ann',
        tokenHash: 's-ann',
        method: 'local',
        lastSeenAt: now,
        expiresAt: now + 1e6,
      })
      .run();
    live.update(users).set({ disabledAt: now }).where(eq(users.id, 'u-bo')).run();
    live
      .insert(sessions)
      .values({ id: 's-bo', userId: 'u-bo', tokenHash: 's-bo', method: 'local', lastSeenAt: now, expiresAt: now + 1e6 })
      .run();
    archived.$client.close();

    applyAccess(join(dir, 'archive.sqlite'), readAccess(live, now));
    const after = openDatabase(join(dir, 'archive.sqlite'));
    cleanups.push(() => after.$client.close());
    const revoked = (id: string) => after.select().from(apiTokens).where(eq(apiTokens.id, id)).get()?.revokedAt ?? null;
    expect(revoked('t-kept')).toBeNull();
    expect(revoked('t-revoked')).not.toBeNull();
    expect(revoked('t-bo')).not.toBeNull();
    expect(after.select().from(invites).get()?.revokedAt).not.toBeNull();
    expect(after.select({ id: sessions.id }).from(sessions).all()).toEqual([{ id: 's-ann' }]);
    // This install never had "open without signing in": the archive's is gone.
    expect(getInstallSetting(after, 'signin.open_as')).toBeNull();
  });
});
