// Before a restore swaps anything in: would some administrator be able to sign in to this install
// afterwards? A Windows app set up to open without signing in has an administrator with no
// sign-in method at all, and restoring its archive on a Docker install (where opening without
// signing in is the desktop window's only) would lock everyone out; the reset-password command
// only helps accounts that already have a password (pre-beta review, 2026-12-10).

import { getInstallSetting } from '@railtally/core';
import type { Db } from '@railtally/db';
import { userIdentities, users } from '@railtally/db/schema';
import { and, eq, isNull } from 'drizzle-orm';
import { sameIssuer } from './oidc.ts';
import type { SignInSettings } from './sign-in-settings.ts';

export interface RestoreSignInContext {
  signIn: SignInSettings;
  /** Which "open without signing in" works here: the desktop window ('app'), any browser ('network'), or none (demo). */
  openAsScope: 'app' | 'network' | null;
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
