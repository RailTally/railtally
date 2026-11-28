// Database operations behind login. Kept in one place so routes stay thin.

import { type Db, schema } from '@railtally/db';
import { and, count, eq, isNull, lt } from 'drizzle-orm';
import type { AuthMode } from '../config.ts';
import { randomToken, sha256 } from './tokens.ts';

const { users, userIdentities, sessions, collections, memberships } = schema;

export interface AuthUser {
  id: string;
  displayName: string;
  email: string | null;
  isInstanceAdmin: boolean;
}

/** A login identity the user arrived with but which isn't linked to an account yet. */
export interface ExternalIdentity {
  provider: Exclude<AuthMode, 'local'>;
  issuer: string;
  subject: string;
  displayName: string | null;
  email: string | null;
}

const toAuthUser = (u: typeof users.$inferSelect): AuthUser => ({
  id: u.id,
  displayName: u.displayName,
  email: u.email,
  isInstanceAdmin: u.isInstanceAdmin,
});

export function userCount(db: Db): number {
  return db.select({ n: count() }).from(users).get()?.n ?? 0;
}

/** Local usernames are case-insensitive: stored trimmed + lowercased. */
export function normalizeUsername(raw: string): string | null {
  const u = raw.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._@-]{0,63}$/.test(u) ? u : null;
}

/** Finds the active (not disabled) user behind an identity. */
export function findUserByIdentity(
  db: Db,
  provider: AuthMode,
  issuer: string,
  subject: string,
): { user: AuthUser; passwordHash: string | null } | null {
  const row = db
    .select({ user: users, passwordHash: userIdentities.passwordHash })
    .from(userIdentities)
    .innerJoin(users, eq(users.id, userIdentities.userId))
    .where(
      and(
        eq(userIdentities.provider, provider),
        eq(userIdentities.issuer, issuer),
        eq(userIdentities.subject, subject),
        isNull(users.disabledAt),
      ),
    )
    .get();
  return row ? { user: toAuthUser(row.user), passwordHash: row.passwordHash } : null;
}

export class SetupAlreadyDoneError extends Error {
  override name = 'SetupAlreadyDoneError';
}

export interface InitialSetup {
  displayName: string;
  email: string | null;
  collectionName: string;
  baseCurrency: string;
  identity: { provider: AuthMode; issuer: string; subject: string; passwordHash: string | null };
}

/**
 * First run: creates the admin user, their login identity, the first collection and
 * the owner membership, all or nothing. Refuses if any user already exists.
 */
export function createInitialSetup(db: Db, input: InitialSetup) {
  return db.transaction((tx) => {
    if ((tx.select({ n: count() }).from(users).get()?.n ?? 0) > 0) throw new SetupAlreadyDoneError();
    const user = tx
      .insert(users)
      .values({ displayName: input.displayName, email: input.email, isInstanceAdmin: true })
      .returning()
      .get();
    tx.insert(userIdentities)
      .values({ userId: user.id, ...input.identity })
      .run();
    const collection = tx
      .insert(collections)
      .values({ name: input.collectionName, baseCurrency: input.baseCurrency, createdBy: user.id })
      .returning()
      .get();
    tx.insert(memberships).values({ collectionId: collection.id, userId: user.id, role: 'owner' }).run();
    return { user: toAuthUser(user), collection: { id: collection.id, name: collection.name } };
  });
}

/**
 * A new account (not an admin) with one login identity, e.g. someone joining through an invite
 * link. Refuses an identity that already belongs to an account.
 */
export function createAccount(
  db: Db,
  input: {
    displayName: string;
    email: string | null;
    identity: { provider: AuthMode; issuer: string; subject: string; passwordHash: string | null };
  },
): AuthUser {
  if (findUserByIdentity(db, input.identity.provider, input.identity.issuer, input.identity.subject)) {
    throw new AccountExistsError();
  }
  return db.transaction((tx) => {
    const user = tx
      .insert(users)
      .values({ displayName: input.displayName, email: input.email, isInstanceAdmin: false })
      .returning()
      .get();
    tx.insert(userIdentities)
      .values({ userId: user.id, ...input.identity })
      .run();
    return toAuthUser(user);
  });
}

export class AccountExistsError extends Error {
  constructor() {
    super('That sign-in already has an account.');
  }
}

export function recordLogin(db: Db, userId: string): void {
  db.update(users).set({ lastLoginAt: Date.now() }).where(eq(users.id, userId)).run();
}

// --- Sessions ---------------------------------------------------------------

const DAY = 24 * 60 * 60 * 1000;
/** Only touch the row when it's this stale, so every request isn't a write. */
const SLIDE_AFTER = 60 * 60 * 1000;

export function createSession(
  db: Db,
  opts: { userId: string; method: 'local' | 'oidc'; userAgent: string | null; days: number },
): string {
  const token = randomToken();
  const now = Date.now();
  db.insert(sessions)
    .values({
      userId: opts.userId,
      tokenHash: sha256(token),
      method: opts.method,
      userAgent: opts.userAgent?.slice(0, 300) ?? null,
      lastSeenAt: now,
      expiresAt: now + opts.days * DAY,
    })
    .run();
  return token;
}

/** Returns the session's user, sliding the expiry forward; null if missing/expired/disabled. */
export function userForSession(db: Db, token: string, days: number): AuthUser | null {
  const now = Date.now();
  const row = db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.tokenHash, sha256(token)))
    .get();
  if (!row) return null;
  if (row.session.expiresAt <= now || row.user.disabledAt !== null) {
    db.delete(sessions).where(eq(sessions.id, row.session.id)).run();
    return null;
  }
  if (now - row.session.lastSeenAt > SLIDE_AFTER) {
    db.update(sessions)
      .set({ lastSeenAt: now, expiresAt: now + days * DAY })
      .where(eq(sessions.id, row.session.id))
      .run();
  }
  return toAuthUser(row.user);
}

export function deleteSession(db: Db, token: string): void {
  db.delete(sessions)
    .where(eq(sessions.tokenHash, sha256(token)))
    .run();
}

export function purgeExpiredSessions(db: Db): number {
  return db.delete(sessions).where(lt(sessions.expiresAt, Date.now())).run().changes;
}
