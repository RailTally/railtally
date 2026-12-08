// Password recovery from the server's command line (decided 2026-11-28), for when nobody who
// can sign in is an administrator able to help, e.g. the only administrator forgot their password:
//
//   node apps/server/src/main.ts reset-password            lists the password accounts
//   node apps/server/src/main.ts reset-password <username> prints a temporary password
//
// Being able to run this on the server proves you run the install, so it needs nothing else.
// The person picks their own password at the next sign-in, and is signed out everywhere, as
// when an administrator sets a temporary password. Never offered over the API or MCP.

import { randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { type Db, NewerDatabaseError, openDatabase, pendingMigrations } from '@railtally/db';
import { listAllAccounts, normalizeUsername, setPassword } from './auth/accounts.ts';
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
  const accounts = listAllAccounts(db).filter((a) => a.username);
  const listing = accounts
    .map((a) => `  ${a.username}  (${a.displayName}${a.isInstanceAdmin ? ', administrator' : ''})`)
    .join('\n');
  if (!rawUsername) {
    if (!accounts.length) return 'No accounts sign in with a password on this RailTally.';
    return `Accounts that sign in with a password:\n${listing}\n\nRun again with a username to give it a temporary password.`;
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
    'Sign in with it; RailTally then asks for a new password. Their other sign-ins were signed out.',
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
      console.log(await resetPasswordCommand(db, args[0]));
    } finally {
      db.$client.close();
    }
  } catch (err) {
    console.error(err instanceof ConfigError ? err.message : err);
    process.exit(1);
  }
}
