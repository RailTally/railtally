// Sign-in checks for a restore (pre-beta review, 2026-12-10).
//
// adminCanSignIn: before a restore swaps anything in, would some administrator be able to sign
// in to this install afterwards? A Windows app set up to open without signing in has an administrator with no
// sign-in method at all, and restoring its archive on a Docker install (where opening without
// signing in is the desktop window's only) would lock everyone out; the reset-password command
// only helps accounts that already have a password (pre-beta review, 2026-12-10).

import { getInstallSetting } from '@railtally/core';
import { type Db, openDatabase } from '@railtally/db';
import { userIdentities, users } from '@railtally/db/schema';
import { and, eq, isNull } from 'drizzle-orm';
import { sameIssuer } from './oidc.ts';
import { type SignInSettings, ssoFingerprint } from './sign-in-settings.ts';

export interface RestoreSignInContext {
  signIn: SignInSettings;
  /** Which "open without signing in" works here: the desktop window ('app'), any browser ('network'), or none (demo). */
  openAsScope: 'app' | 'network' | null;
  /** This install's public address (a single sign-on test proves it for this address only). */
  publicUrl: string;
}

/** Whether an active administrator in `db` (a restored database) could get in on this install. */
export function adminCanSignIn(db: Db, ctx: RestoreSignInContext): boolean {
  const { fromEnv } = ctx.signIn;
  // Sign-in as it will be once this database is live: the environment, or its stored choices.
  const now = ctx.signIn.resolve(fromEnv.methods && fromEnv.sessionDays ? null : getInstallSetting(db, 'signin'));
  const admins = db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.isInstanceAdmin, true), isNull(users.disabledAt)))
    .all()
    .map((u) => u.id);
  if (!admins.length) return false;

  const openAs = getInstallSetting(db, 'signin.open_as');
  if (ctx.openAsScope && openAs && openAs.scope === ctx.openAsScope && admins.includes(openAs.userId)) return true;

  // Single sign-on counts only through a provider that works here now (set by the environment,
  // or stored and tested on this install with the same details): one the archive brings was
  // tested at its old address, which the provider may not let this install use (Codex
  // adversarial review of c646306).
  // Tested here counts even while switched off here: the restored settings decide whether it's on
  // (Codex review of 8fee6a5).
  const storedHere = ctx.signIn.stored()?.sso;
  const testedHere =
    storedHere && storedHere.tested === ssoFingerprint(storedHere, ctx.publicUrl) ? ctx.signIn.storedProvider() : null;
  const working = [...ctx.signIn.now().oidc, ...(testedHere ? [testedHere] : [])];
  const ssoHere = (issuer: string) =>
    now.oidc.some((p) => sameIssuer(p.issuer, issuer) && working.some((w) => ctx.signIn.sameProvider(p, w)));
  for (const id of admins) {
    const methods = db.select().from(userIdentities).where(eq(userIdentities.userId, id)).all();
    for (const m of methods) {
      if (m.provider === 'local' && now.modes.includes('local') && m.passwordHash) return true;
      if (m.provider === 'oidc' && now.modes.includes('oidc') && ssoHere(m.issuer)) return true;
      if (m.provider === 'trusted_header' && now.modes.includes('trusted_header')) return true;
    }
  }
  return false;
}

/**
 * Makes an unpacked archive's database (`dbFile`, possibly an older schema, before the swap)
 * carry no access the install has since taken away (pre-beta review, 2026-12-10). Sign-ins,
 * API tokens and invite links stay working only if they work on the install now: the archive's
 * own sessions are replaced by today's (for accounts it has), and its tokens and invite links
 * that are revoked, used, expired or unknown here are revoked. Plain SQL on columns these tables
 * have had since they were made, so it works on any archive this version can restore.
 * Passwords are left as the archive has them.
 */
export function carryOverAccess(dbFile: string, current: Db, now = Date.now()): void {
  const live = current.$client;
  const sessions = live.prepare('select * from sessions where expires_at > ?').all(now) as Record<string, unknown>[];
  const activeHashes = (sql: string) => new Set((live.prepare(sql).all(now) as { h: string }[]).map((r) => r.h));
  const tokens = activeHashes(
    'select token_hash as h from api_tokens where revoked_at is null and (expires_at is null or expires_at > ?)',
  );
  const invites = activeHashes(
    'select token_hash as h from invites where revoked_at is null and used_at is null and expires_at > ?',
  );

  const restored = openDatabase(dbFile);
  try {
    const sql = restored.$client;
    const has = (table: string) =>
      sql.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(table) !== undefined;
    sql.transaction(() => {
      if (has('sessions')) {
        sql.prepare('delete from sessions').run();
        const active = sql.prepare('select 1 from users where id = ? and disabled_at is null');
        const insert = sql.prepare(
          `insert or ignore into sessions (id, user_id, token_hash, method, user_agent, created_at, last_seen_at, expires_at)
           values (@id, @user_id, @token_hash, @method, @user_agent, @created_at, @last_seen_at, @expires_at)`,
        );
        for (const s of sessions) if (active.get(s.user_id)) insert.run(s);
      }
      const revoke = (table: string, live: Set<string>, open: string) => {
        if (!has(table)) return;
        const rows = sql.prepare(`select id, token_hash as h from ${table} where ${open}`).all() as {
          id: string;
          h: string;
        }[];
        const stop = sql.prepare(`update ${table} set revoked_at = ? where id = ?`);
        for (const r of rows) if (!live.has(r.h)) stop.run(now, r.id);
      };
      revoke('api_tokens', tokens, 'revoked_at is null');
      revoke('invites', invites, 'revoked_at is null and used_at is null');
    })();
  } finally {
    restored.$client.close();
  }
}
