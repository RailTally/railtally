// Sign-in and a restore (pre-beta review, 2026-12-10).
//
// A restore brings back the archive's collections, accounts and passwords, but not how this
// install signs people in, nor any way in it has taken away since:
//  - adminCanSignIn: before anything is swapped, would some administrator in the archive be able
//    to sign in here afterwards? (A Windows app's account that opened without signing in has no
//    sign-in method at all: on Docker nobody could get in.)
//  - readAccess / applyAccess: this install's sign-in settings, sessions, API tokens and invite
//    links as they are now, written into the unpacked archive before it goes live.

import { getInstallSetting } from '@railtally/core';
import { type Db, openDatabase } from '@railtally/db';
import { userIdentities, users } from '@railtally/db/schema';
import { and, eq, isNull } from 'drizzle-orm';
import { sameIssuer } from './oidc.ts';
import type { SignInSettings } from './sign-in-settings.ts';

export interface RestoreSignInContext {
  /** Sign-in as it is on this install now (it stays so after the restore: see applyAccess). */
  signIn: SignInSettings;
  /** This install's database, for "open without signing in". */
  current: Db;
  /** Which "open without signing in" works here: the desktop window ('app'), any browser ('network'), or none (demo). */
  openAsScope: 'app' | 'network' | null;
}

/** Whether an active administrator in `db` (a restored database) could get in on this install. */
export function adminCanSignIn(db: Db, ctx: RestoreSignInContext): boolean {
  const now = ctx.signIn.now();
  const admins = db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.isInstanceAdmin, true), isNull(users.disabledAt)))
    .all()
    .map((u) => u.id);
  if (!admins.length) return false;

  const openAs = getInstallSetting(ctx.current, 'signin.open_as');
  if (ctx.openAsScope && openAs && openAs.scope === ctx.openAsScope && admins.includes(openAs.userId)) return true;

  for (const id of admins) {
    const methods = db.select().from(userIdentities).where(eq(userIdentities.userId, id)).all();
    for (const m of methods) {
      if (m.provider === 'local' && now.modes.includes('local') && m.passwordHash) return true;
      if (m.provider === 'oidc' && now.modes.includes('oidc') && now.oidc.some((p) => sameIssuer(p.issuer, m.issuer)))
        return true;
      if (m.provider === 'trusted_header' && now.modes.includes('trusted_header')) return true;
    }
  }
  return false;
}

/** Install-wide settings that say how this install signs people in (kept by a restore). */
const SIGN_IN_KEYS = ['signin', 'signin.open_as'] as const;
const KEY_LIST = SIGN_IN_KEYS.map(() => '?').join(', ');

export interface AccessSnapshot {
  now: number;
  settings: { id: string; key: string; value: string; updated_at: number }[];
  sessions: Record<string, unknown>[];
  tokens: Set<string>;
  invites: Set<string>;
}

/**
 * This install's ways in, right now. Read just before its database closes for the swap, so no
 * sign-out, revocation or sign-in can land in between (Antigravity and Codex reviews of 321621e).
 * Only what works now counts: sessions and tokens of people not disabled, tokens whose owner is
 * still a member of the token's collection, open invite links.
 */
export function readAccess(live: Db, now = Date.now()): AccessSnapshot {
  const sql = live.$client;
  const hashes = (query: string) => new Set((sql.prepare(query).all(now) as { h: string }[]).map((r) => r.h));
  return {
    now,
    settings: sql
      .prepare(`select id, key, value, updated_at from settings where collection_id is null and key in (${KEY_LIST})`)
      .all(...SIGN_IN_KEYS) as AccessSnapshot['settings'],
    sessions: sql
      .prepare(
        `select s.* from sessions s join users u on u.id = s.user_id
         where s.expires_at > ? and u.disabled_at is null`,
      )
      .all(now) as Record<string, unknown>[],
    tokens: hashes(
      `select t.token_hash as h from api_tokens t
       join users u on u.id = t.user_id
       join memberships m on m.user_id = t.user_id and m.collection_id = t.collection_id
       where t.revoked_at is null and (t.expires_at is null or t.expires_at > ?) and u.disabled_at is null`,
    ),
    invites: hashes(
      'select token_hash as h from invites where revoked_at is null and used_at is null and expires_at > ?',
    ),
  };
}

/**
 * Writes `snapshot` into an unpacked archive's database (`dbFile`, before it goes live, possibly
 * an older schema): this install's sign-in settings replace the archive's; its sessions replace
 * the archive's (for accounts the archive has and hasn't disabled); the archive's open tokens and
 * invite links not working here now are revoked. Plain SQL on columns these tables have had since
 * they were made (every archive has them: archives came after sessions, 0002). Passwords stay as
 * the archive has them.
 */
export function applyAccess(dbFile: string, snapshot: AccessSnapshot): void {
  const restored = openDatabase(dbFile);
  try {
    const sql = restored.$client;
    // Written after the unpacked files were synced to disk: make this commit durable itself.
    sql.pragma('synchronous = FULL');
    const has = (table: string) =>
      sql.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(table) !== undefined;
    sql.transaction(() => {
      sql.prepare(`delete from settings where collection_id is null and key in (${KEY_LIST})`).run(...SIGN_IN_KEYS);
      const setting = sql.prepare(
        'insert into settings (id, collection_id, key, value, updated_at) values (@id, null, @key, @value, @updated_at)',
      );
      for (const s of snapshot.settings) setting.run(s);

      sql.prepare('delete from sessions').run();
      const active = sql.prepare('select 1 from users where id = ? and disabled_at is null');
      const insert = sql.prepare(
        `insert or ignore into sessions (id, user_id, token_hash, method, user_agent, created_at, last_seen_at, expires_at)
         values (@id, @user_id, @token_hash, @method, @user_agent, @created_at, @last_seen_at, @expires_at)`,
      );
      for (const s of snapshot.sessions) if (active.get(s.user_id)) insert.run(s);

      const revoke = (table: string, working: Set<string>, open: string) => {
        if (!has(table)) return;
        const rows = sql.prepare(`select id, token_hash as h from ${table} where ${open}`).all() as {
          id: string;
          h: string;
        }[];
        const stop = sql.prepare(`update ${table} set revoked_at = ? where id = ?`);
        for (const r of rows) if (!working.has(r.h)) stop.run(snapshot.now, r.id);
      };
      revoke('api_tokens', snapshot.tokens, 'revoked_at is null');
      revoke('invites', snapshot.invites, 'revoked_at is null and used_at is null');
    })();
  } finally {
    restored.$client.close();
  }
}
