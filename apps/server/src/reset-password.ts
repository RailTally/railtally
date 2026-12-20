// Password recovery from the server's command line (decided 2026-11-28), for when nobody who
// can sign in is an administrator able to help, e.g. the only administrator forgot their password:
//
//   node apps/server/src/main.ts reset-password            lists the password accounts
//   node apps/server/src/main.ts reset-password <username> prints a temporary password
//   node apps/server/src/main.ts reset-password --admin <account id> <username>
//       gives an administrator with no password (single sign-on only, or a Windows app's account
//       that opened without signing in) a username and a temporary password (pre-beta review)
//
// Being able to run this on the server proves you run the install, so it needs nothing else.
// The person picks their own password at the next sign-in, and is signed out everywhere, as
// when an administrator sets a temporary password. Never offered over the API or MCP.

import { randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { getInstallSetting } from '@railtally/core';
import { type Db, NewerDatabaseError, openDatabase, pendingMigrations } from '@railtally/db';
import { sessions, userRecoveryCodes, users, userTotp } from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { AccountRuleError, addSignInMethod, listAllAccounts, normalizeUsername, setPassword } from './auth/accounts.ts';
import { hashPassword } from './auth/passwords.ts';
import { ConfigError, loadConfig } from './config.ts';

/** Easy to read out and type: 3 groups of 4, no look-alike characters. */
export function temporaryPassword(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const s = Array.from({ length: 12 }, () => chars[randomInt(chars.length)]).join('');
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

/** What the command prints (to stdout), or a ConfigError explaining why it can't. */
export async function resetPasswordCommand(db: Db, rawUsername: string | undefined): Promise<string> {
  const all = listAllAccounts(db);
  const accounts = all.filter((a) => a.username);
  const listing = accounts
    .map((a) => `  ${a.username}  (${a.displayName}${a.isInstanceAdmin ? ', administrator' : ''})`)
    .join('\n');
  if (!rawUsername) {
    const noPassword = all.filter((a) => !a.username && a.isInstanceAdmin && a.disabledAt === null);
    const others = noPassword.length
      ? `\n\nAdministrators with no password:\n${noPassword.map((a) => `  ${a.id}  (${a.displayName})`).join('\n')}\n\nTo give one a username and a temporary password: reset-password --admin <id> <new username>`
      : '';
    if (!accounts.length) return `No accounts sign in with a password on this RailTally.${others}`;
    return `Accounts that sign in with a password:\n${listing}\n\nRun again with a username to give it a temporary password.${others}`;
  }
  const username = normalizeUsername(rawUsername);
  const account = accounts.find((a) => a.username === username);
  if (!account) {
    throw new ConfigError(
      `No account signs in as "${rawUsername}".${listing ? ` Accounts with a password:\n${listing}` : ''}`,
    );
  }
  const password = temporaryPassword();
  setPassword(db, account.id, await hashPassword(password), { temporary: true, keepSessionToken: null });
  return [
    `Temporary password for ${account.username} (${account.displayName}): ${password}`,
    'Sign in with it; RailTally then asks for a new password. Their other sign-ins were signed out, and two-step sign-in is off until they turn it on again.',
  ].join('\n');
}

/**
 * Gives an active administrator who has no password a username and a temporary password, so an
 * install whose only administrators can't sign in any more (single sign-on gone, or a Windows
 * app's account restored on Docker) can be got back into (pre-beta review, 2026-12-10).
 */
export async function giveAdminPasswordCommand(
  db: Db,
  accountId: string,
  rawUsername: string | undefined,
  opts: { passwordsOn?: boolean } = {},
): Promise<string> {
  const account = listAllAccounts(db).find((a) => a.id === accountId);
  if (!account?.isInstanceAdmin || account.disabledAt !== null) {
    throw new ConfigError(`No active administrator has the id "${accountId}". Run reset-password to list them.`);
  }
  if (account.username) {
    throw new ConfigError(
      `${account.displayName} already signs in as "${account.username}": run reset-password ${account.username}`,
    );
  }
  const username = rawUsername ? normalizeUsername(rawUsername) : null;
  if (!username) {
    throw new ConfigError('Give a username: letters, digits and . _ @ -, up to 64 characters.');
  }
  const password = temporaryPassword();
  const hash = await hashPassword(password);
  try {
    db.transaction((tx) => {
      const added = addSignInMethod(tx as unknown as Db, account.id, {
        provider: 'local',
        issuer: '',
        subject: username,
        passwordHash: hash,
      });
      // Another run got there first: its password is the one saved (Codex review of c7e3115).
      if (added !== 'added') {
        throw new ConfigError(`${account.displayName} has a password now: run reset-password ${username}`);
      }
      tx.update(users).set({ mustChangePassword: true, updatedAt: Date.now() }).where(eq(users.id, account.id)).run();
      // The way back in after a lost phone: the old authenticator and recovery codes go too, even
      // when the person's password sign-in had been removed in the meantime (Codex review of cc832a9).
      tx.delete(userTotp).where(eq(userTotp.userId, account.id)).run();
      tx.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, account.id)).run();
      tx.delete(sessions).where(eq(sessions.userId, account.id)).run();
    });
  } catch (err) {
    if (err instanceof AccountRuleError) throw new ConfigError(`"${username}" can't be used: ${err.message}`);
    throw err;
  }
  // Whether passwords work here: the environment decides when it sets the methods, else the
  // Sign-in screen's setting (Codex review of c7e3115).
  const off = opts.passwordsOn === undefined ? !getInstallSetting(db, 'signin').password : !opts.passwordsOn;
  return [
    `${account.displayName} now signs in as ${username} with the temporary password: ${password}`,
    'Sign in with it; RailTally then asks for a new password. Their other sign-ins were signed out, and two-step sign-in is off until they turn it on again.',
    ...(off
      ? ['Password sign-in is turned off on this install: start it with RAILTALLY_AUTH_MODES=local to sign in.']
      : []),
  ].join('\n');
}

export async function runResetPassword(args: string[]): Promise<void> {
  try {
    const config = loadConfig();
    if (!existsSync(config.dbPath)) {
      throw new ConfigError(`No database at ${config.dbPath}. Check RAILTALLY_DATA_DIR.`);
    }
    const db = openDatabase(config.dbPath);
    try {
      const pending = pendingMigrations(db);
      if (pending < 0) throw new ConfigError(new NewerDatabaseError().message);
      if (pending > 0) {
        throw new ConfigError('The database needs upgrading. Start the RailTally server once, then try again.');
      }
      console.log(
        args[0] === '--admin'
          ? await giveAdminPasswordCommand(db, args[1] ?? '', args[2], {
              passwordsOn:
                (config.auth.fromEnv?.methods ?? true)
                  ? config.auth.modes.includes('local')
                  : getInstallSetting(db, 'signin').password,
            })
          : await resetPasswordCommand(db, args[0]),
      );
    } finally {
      db.$client.close();
    }
  } catch (err) {
    console.error(err instanceof ConfigError ? err.message : err);
    process.exit(1);
  }
}
