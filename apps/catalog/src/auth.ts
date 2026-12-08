// Staff sign-in for the admin web interface (docs/community-catalog.md §5 Accounts, §6.6).
// Username and password; the first account is made on the server's command line. Passwords
// use the same argon2id scheme as RailTally (apps/server/src/auth/passwords.ts), with Node's
// built-in crypto, so the catalog needs no extra dependency.

import { argon2, createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { audit, type CatalogDb, newId } from './db.ts';

export const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 1024;
const ARGON = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 };
/** A session ends after this long without use. */
export const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;

const b64 = (buf: Buffer) => buf.toString('base64').replace(/=+$/, '');
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

function derive(password: string, salt: Buffer, p: typeof ARGON): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2('argon2id', { message: password, nonce: salt, ...p }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, ARGON);
  return `$argon2id$v=19$m=${ARGON.memory},t=${ARGON.passes},p=${ARGON.parallelism}$${b64(salt)}$${b64(hash)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const m = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/.exec(stored);
  if (!m || password.length > MAX_PASSWORD_LENGTH) return false;
  const expected = Buffer.from(m[5] as string, 'base64');
  const actual = await derive(password, Buffer.from(m[4] as string, 'base64'), {
    memory: Number(m[1]),
    passes: Number(m[2]),
    parallelism: Number(m[3]),
    tagLength: expected.length,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

let dummyHash: Promise<string> | null = null;
/** Same time as a real check, so timing doesn't reveal which usernames exist. */
async function burnCheck(password: string): Promise<void> {
  dummyHash ??= hashPassword('railtally-catalog-dummy');
  await verifyPassword(password, await dummyHash);
}

/** Easy to read out and type: 4 groups of 4, no look-alike characters. */
export function generatePassword(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const s = Array.from({ length: 16 }, () => chars[randomInt(chars.length)]).join('');
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}-${s.slice(12)}`;
}

export interface Staff {
  id: string;
  username: string;
  displayName: string;
  role: 'maintainer' | 'moderator';
}

export function passwordProblem(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password.length > MAX_PASSWORD_LENGTH) return 'That password is too long.';
  return null;
}

const normalizeUsername = (u: string) => u.trim().toLowerCase();

/** Creates a staff account (command line). Returns the generated password. */
export async function createStaff(
  db: CatalogDb,
  input: { username: string; displayName?: string; role?: 'maintainer' | 'moderator' },
): Promise<string> {
  const username = normalizeUsername(input.username);
  if (!/^[a-z0-9._-]{2,40}$/.test(username)) {
    throw new Error('Usernames: 2-40 letters, numbers, dots, dashes or underscores.');
  }
  if (db.prepare('SELECT 1 FROM accounts WHERE username = ?').get(username)) throw new Error(`"${username}" is taken.`);
  const password = generatePassword();
  const id = newId();
  db.prepare(
    'INSERT INTO accounts (id, username, display_name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    id,
    username,
    input.displayName?.trim() || username,
    input.role ?? 'maintainer',
    await hashPassword(password),
    Date.now(),
  );
  audit(db, {
    actor: 'command line',
    action: 'create_account',
    targetType: 'accounts',
    targetId: id,
    detail: { username },
  });
  return password;
}

/** Gives a staff account a new generated password and signs it out everywhere (command line). */
export async function resetStaffPassword(db: CatalogDb, rawUsername: string): Promise<string> {
  const row = db.prepare('SELECT id FROM accounts WHERE username = ?').get(normalizeUsername(rawUsername)) as
    | { id: string }
    | undefined;
  if (!row) throw new Error(`No account "${rawUsername}".`);
  const password = generatePassword();
  db.prepare('UPDATE accounts SET password_hash = ? WHERE id = ?').run(await hashPassword(password), row.id);
  db.prepare('DELETE FROM sessions WHERE account_id = ?').run(row.id);
  audit(db, { actor: 'command line', action: 'reset_password', targetType: 'accounts', targetId: row.id });
  return password;
}

/** Checks a username and password; returns the account or null. */
export async function checkSignIn(db: CatalogDb, rawUsername: string, password: string): Promise<Staff | null> {
  const row = db
    .prepare(
      "SELECT id, username, display_name, role, password_hash FROM accounts WHERE username = ? AND disabled_at IS NULL AND role IN ('maintainer', 'moderator')",
    )
    .get(normalizeUsername(rawUsername)) as
    | { id: string; username: string; display_name: string; role: Staff['role']; password_hash: string | null }
    | undefined;
  if (!row?.password_hash) {
    await burnCheck(password);
    return null;
  }
  if (!(await verifyPassword(password, row.password_hash))) return null;
  return { id: row.id, username: row.username, displayName: row.display_name, role: row.role };
}

/** Starts a session; returns the cookie value (only its hash is stored). */
export function startSession(db: CatalogDb, accountId: string): string {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare(
    'INSERT INTO sessions (id, account_id, token_hash, csrf, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(newId(), accountId, sha256(token), randomBytes(24).toString('base64url'), now, now, now + SESSION_IDLE_MS);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
  return token;
}

/** The signed-in staff member and the session's CSRF token, sliding the expiry; null if none. */
export function sessionFor(db: CatalogDb, token: string | undefined): (Staff & { csrf: string }) | null {
  if (!token) return null;
  const now = Date.now();
  const row = db
    .prepare(
      `SELECT s.id AS session_id, s.csrf, s.expires_at, a.id, a.username, a.display_name, a.role
       FROM sessions s JOIN accounts a ON a.id = s.account_id
       WHERE s.token_hash = ? AND a.disabled_at IS NULL AND a.role IN ('maintainer', 'moderator')`,
    )
    .get(sha256(token)) as
    | {
        session_id: string;
        csrf: string;
        expires_at: number;
        id: string;
        username: string;
        display_name: string;
        role: Staff['role'];
      }
    | undefined;
  if (!row) return null;
  if (row.expires_at <= now) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(row.session_id);
    return null;
  }
  db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?').run(
    now,
    now + SESSION_IDLE_MS,
    row.session_id,
  );
  return { id: row.id, username: row.username, displayName: row.display_name, role: row.role, csrf: row.csrf };
}

export function endSession(db: CatalogDb, token: string | undefined): void {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

/** Changes a password after checking the current one; other sessions are signed out. */
export async function changePassword(
  db: CatalogDb,
  staff: Staff,
  current: string,
  next: string,
  keepToken: string,
): Promise<string | null> {
  const row = db.prepare('SELECT password_hash FROM accounts WHERE id = ?').get(staff.id) as {
    password_hash: string | null;
  };
  if (!row.password_hash || !(await verifyPassword(current, row.password_hash)))
    return 'Your current password is wrong.';
  const problem = passwordProblem(next);
  if (problem) return problem;
  db.prepare('UPDATE accounts SET password_hash = ? WHERE id = ?').run(await hashPassword(next), staff.id);
  db.prepare('DELETE FROM sessions WHERE account_id = ? AND token_hash <> ?').run(staff.id, sha256(keepToken));
  audit(db, { actor: staff.username, action: 'change_password', targetType: 'accounts', targetId: staff.id });
  return null;
}

/**
 * Failed sign-ins per address: after `limit` in 15 minutes, sign-in waits. Attempts still being
 * checked count as failures until they finish, so many sent at once can't all get past the limit
 * while the password hashes run (Codex review #21); and only a few are checked at a time overall.
 */
export class SignInLimiter {
  private failures = new Map<string, number[]>();
  private running = new Map<string, number>();
  private runningTotal = 0;
  private readonly limit: number;
  private readonly maxRunning: number;
  constructor(limit = 10, maxRunning = 4) {
    this.limit = limit;
    this.maxRunning = maxRunning;
  }
  blocked(key: string, now = Date.now()): boolean {
    const recent = (this.failures.get(key) ?? []).filter((t) => now - t < 15 * 60 * 1000);
    if (recent.length) this.failures.set(key, recent);
    else this.failures.delete(key);
    return recent.length + (this.running.get(key) ?? 0) >= this.limit;
  }
  /** Too many sign-ins being checked right now, from anywhere: try again shortly. */
  get busy(): boolean {
    return this.runningTotal >= this.maxRunning;
  }
  /** Marks an attempt as being checked; call `finish` when it's done, whatever the outcome. */
  start(key: string): void {
    this.running.set(key, (this.running.get(key) ?? 0) + 1);
    this.runningTotal++;
  }
  finish(key: string): void {
    const n = (this.running.get(key) ?? 1) - 1;
    if (n > 0) this.running.set(key, n);
    else this.running.delete(key);
    this.runningTotal = Math.max(0, this.runningTotal - 1);
  }
  fail(key: string, now = Date.now()): void {
    const times = [...(this.failures.get(key) ?? []), now];
    this.failures.delete(key); // re-insert: the Map's order is oldest activity first
    this.failures.set(key, times);
    // Bounded without wiping every lockout at once (L2 review E5): expired keys go first,
    // then the oldest.
    if (this.failures.size > 10_000) {
      for (const [k, t] of this.failures) if (t.every((x) => now - x >= 15 * 60 * 1000)) this.failures.delete(k);
      for (const k of this.failures.keys()) {
        if (this.failures.size <= 10_000) break;
        this.failures.delete(k);
      }
    }
  }
  /** Keys being tracked (for tests). */
  get size(): number {
    return this.failures.size;
  }
  clear(key: string): void {
    this.failures.delete(key);
  }
}
