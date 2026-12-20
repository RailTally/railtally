// Database operations behind login. Kept in one place so routes stay thin.

import { type Message, type MessageKey, type MessageParams, msg, setInstallSetting } from '@railtally/core';
import type { UnitSystem } from '@railtally/core/units';
import { type Db, schema } from '@railtally/db';
import { and, count, eq, isNull, lt, ne } from 'drizzle-orm';
import type { AuthMode } from '../config.ts';
import { randomToken, sha256 } from './tokens.ts';

const { users, userIdentities, sessions, collections, memberships, userTotp, userRecoveryCodes } = schema;

export interface AuthUser {
  id: string;
  displayName: string;
  email: string | null;
  isInstanceAdmin: boolean;
  /** An administrator set their password; they must pick their own before doing anything else. */
  mustChangePassword: boolean;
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
  mustChangePassword: u.mustChangePassword,
});

export function userCount(db: Db): number {
  return db.select({ n: count() }).from(users).get()?.n ?? 0;
}

/**
 * Whether first-run setup is still to do: no accounts yet. On a demo install the visitors'
 * sandbox accounts don't count (the pool makes them from the first minute, before anyone has
 * set the install up); they never have a way to sign in, so an account there is one with a
 * sign-in or instance admin rights (Codex adversarial review 2026-12-09, batch 9).
 */
export function setupNeeded(db: Db, demo: boolean): boolean {
  if (!demo) return userCount(db) === 0;
  const withSignIn = db.select({ id: userIdentities.userId }).from(userIdentities).limit(1).get();
  const admin = db.select({ id: users.id }).from(users).where(eq(users.isInstanceAdmin, true)).limit(1).get();
  return !withSignIn && !admin;
}

/** An account that may be used right now (exists, not disabled), or null. */
export function activeUser(db: Db, userId: string): AuthUser | null {
  const row = db.select().from(users).where(eq(users.id, userId)).get();
  return row && row.disabledAt === null ? toAuthUser(row) : null;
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
  /** Metric or imperial display; imperial when not given (the column default). */
  units?: UnitSystem;
  /** Null: no way to sign in yet (desktop app opening without sign-in; a password can be added later). */
  identity: { provider: AuthMode; issuer: string; subject: string; passwordHash: string | null } | null;
  /** A demo install: its visitors' sandbox accounts don't count as set up (setupNeeded). */
  demo?: boolean;
  /** Desktop app: open without signing in as this new administrator (signin.open_as, scope app). */
  openWithoutSignIn?: boolean;
  /**
   * Community catalog switches ticked at setup (catalog.lookup / catalog.submit). Only turn them
   * on; sending only with lookups. Saved with the account, so setup never ends half-chosen.
   */
  catalog?: { lookup: boolean; submit: boolean };
  /** Road name lookups on Wikidata ticked at setup (lookup.online). Only turns it on. */
  wikidataLookup?: boolean;
  /** Checking GitHub for new releases ticked at setup (update.check). Only turns it on. */
  updateCheck?: boolean;
}

/**
 * First run: creates the admin user, their login identity, the first collection and
 * the owner membership, all or nothing. Refuses once setup is done (setupNeeded).
 */
export function createInitialSetup(db: Db, input: InitialSetup) {
  return db.transaction((tx) => {
    if (!setupNeeded(tx as unknown as Db, input.demo ?? false)) throw new SetupAlreadyDoneError();
    const user = tx
      .insert(users)
      .values({ displayName: input.displayName, email: input.email, isInstanceAdmin: true })
      .returning()
      .get();
    if (input.identity) {
      tx.insert(userIdentities)
        .values({ userId: user.id, ...input.identity })
        .run();
    }
    const collection = tx
      .insert(collections)
      .values({
        name: input.collectionName,
        baseCurrency: input.baseCurrency,
        ...(input.units ? { units: input.units } : {}),
        createdBy: user.id,
      })
      .returning()
      .get();
    tx.insert(memberships).values({ collectionId: collection.id, userId: user.id, role: 'owner' }).run();
    if (input.openWithoutSignIn) {
      setInstallSetting(tx as unknown as Db, 'signin.open_as', { userId: user.id, scope: 'app' });
    }
    if (input.catalog?.lookup) {
      setInstallSetting(tx as unknown as Db, 'catalog.lookup', true);
      if (input.catalog.submit) setInstallSetting(tx as unknown as Db, 'catalog.submit', true);
    }
    if (input.wikidataLookup) setInstallSetting(tx as unknown as Db, 'lookup.online', true);
    if (input.updateCheck) setInstallSetting(tx as unknown as Db, 'update.check', true);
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
    /** An administrator made it with a temporary password. */
    mustChangePassword?: boolean;
  },
): AuthUser {
  if (findUserByIdentity(db, input.identity.provider, input.identity.issuer, input.identity.subject)) {
    throw new AccountExistsError();
  }
  return db.transaction((tx) => {
    const user = tx
      .insert(users)
      .values({
        displayName: input.displayName,
        email: input.email,
        isInstanceAdmin: false,
        mustChangePassword: input.mustChangePassword ?? false,
      })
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

// --- Administrators managing accounts (decided 2026-11-28) -------------------------------
// Browser login + instance administrator only; never API tokens or MCP.

export class AccountRuleError extends Error {
  code: string;
  /** The message's key in core.json (server.accounts.*), so the screen can translate it. */
  messageKey: MessageKey;
  params: MessageParams;
  constructor(code: string, message: Message) {
    super(message.text);
    this.code = code;
    this.messageKey = message.key;
    this.params = message.params;
  }
}

export interface AccountListRow {
  id: string;
  displayName: string;
  email: string | null;
  isInstanceAdmin: boolean;
  mustChangePassword: boolean;
  /** Local username, if they sign in with a password. */
  username: string | null;
  signIn: string[];
  collections: number;
  lastLoginAt: number | null;
  disabledAt: number | null;
  createdAt: number;
}

/** Every account on the install, for Settings → Admin → Accounts. */
export function listAllAccounts(db: Db): AccountListRow[] {
  const ids = db.select().from(userIdentities).all();
  const counts = new Map(
    db
      .select({ userId: memberships.userId, n: count() })
      .from(memberships)
      .groupBy(memberships.userId)
      .all()
      .map((r) => [r.userId, r.n]),
  );
  return db
    .select()
    .from(users)
    .all()
    .map((u) => {
      const mine = ids.filter((i) => i.userId === u.id);
      return {
        id: u.id,
        displayName: u.displayName,
        email: u.email,
        isInstanceAdmin: u.isInstanceAdmin,
        mustChangePassword: u.mustChangePassword,
        username: mine.find((i) => i.provider === 'local')?.subject ?? null,
        signIn: [...new Set(mine.map((i) => i.provider))],
        collections: counts.get(u.id) ?? 0,
        lastLoginAt: u.lastLoginAt,
        disabledAt: u.disabledAt,
        createdAt: u.createdAt,
      };
    })
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/** Makes someone an administrator of the install, or not. There is always at least one. */
export function setInstanceAdmin(db: Db, userId: string, isAdmin: boolean): AuthUser {
  return db.transaction((tx) => {
    const user = tx.select().from(users).where(eq(users.id, userId)).get();
    if (!user) throw new AccountRuleError('not_found', msg('server.accounts.noSuchAccount'));
    if (user.isInstanceAdmin === isAdmin) return toAuthUser(user);
    if (isAdmin && user.disabledAt !== null) {
      throw new AccountRuleError('disabled', msg('server.accounts.turnedOff'));
    }
    if (!isAdmin) {
      const others = tx
        .select({ n: count() })
        .from(users)
        .where(and(eq(users.isInstanceAdmin, true), isNull(users.disabledAt), ne(users.id, userId)))
        .get();
      if (!others?.n) {
        throw new AccountRuleError('last_admin', msg('server.accounts.lastAdmin'));
      }
    }
    const after = tx
      .update(users)
      .set({ isInstanceAdmin: isAdmin, updatedAt: Date.now() })
      .where(eq(users.id, userId))
      .returning()
      .get();
    return toAuthUser(after);
  });
}

/** Their local username, or null when they don't sign in with a password. */
export function localUsername(db: Db, userId: string): string | null {
  return (
    db
      .select({ subject: userIdentities.subject })
      .from(userIdentities)
      .where(and(eq(userIdentities.userId, userId), eq(userIdentities.provider, 'local')))
      .get()?.subject ?? null
  );
}

export function passwordHashOf(db: Db, userId: string): string | null {
  return (
    db
      .select({ hash: userIdentities.passwordHash })
      .from(userIdentities)
      .where(and(eq(userIdentities.userId, userId), eq(userIdentities.provider, 'local')))
      .get()?.hash ?? null
  );
}

/**
 * Replaces a local password. `temporary` (an administrator set it) makes them pick their own at
 * the next sign-in. Signs out their other sessions (all of them when `keepSessionToken` is null).
 */
export function setPassword(
  db: Db,
  userId: string,
  passwordHash: string,
  opts: { temporary: boolean; keepSessionToken: string | null; ifCurrentHash?: string },
): void {
  db.transaction(
    (tx) => {
      // `ifCurrentHash`: only if the password is still the one that was checked (a reset by an
      // administrator while the check ran wins; Codex adversarial review 2026-12-09).
      if (opts.ifCurrentHash !== undefined && passwordHashOf(tx as unknown as Db, userId) !== opts.ifCurrentHash) {
        throw new AccountRuleError('password_changed', msg('server.accounts.passwordChangedMeanwhile'));
      }
      const changed = tx
        .update(userIdentities)
        .set({ passwordHash, updatedAt: Date.now() })
        .where(and(eq(userIdentities.userId, userId), eq(userIdentities.provider, 'local')))
        .run().changes;
      if (!changed) throw new AccountRuleError('no_password', msg('server.accounts.noPassword'));
      tx.update(users)
        .set({ mustChangePassword: opts.temporary, updatedAt: Date.now() })
        .where(eq(users.id, userId))
        .run();
      // A temporary password (an administrator, or the command line on the server) is the way back
      // in for someone who lost their phone, so it also turns two-step sign-in off.
      if (opts.temporary) {
        tx.delete(userTotp).where(eq(userTotp.userId, userId)).run();
        tx.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, userId)).run();
      }
      const keep = opts.keepSessionToken ? sha256(opts.keepSessionToken) : null;
      tx.delete(sessions)
        .where(keep ? and(eq(sessions.userId, userId), ne(sessions.tokenHash, keep)) : eq(sessions.userId, userId))
        .run();
      // Immediate: holds the write lock from the hash check to the write, so a reset from another
      // process (the command line) can't land in between.
    },
    { behavior: 'immediate' },
  );
}

// --- Sign-in methods: several per account, linked by the person (decided 2026-11-29) ------
// Linking always means signing in with the new method while already signed in. Accounts are
// never matched up by email address.

export interface SignInMethodRow {
  id: string;
  provider: AuthMode;
  issuer: string;
  subject: string;
  createdAt: number;
}

export function listSignInMethods(db: Db, userId: string): SignInMethodRow[] {
  return db
    .select({
      id: userIdentities.id,
      provider: userIdentities.provider,
      issuer: userIdentities.issuer,
      subject: userIdentities.subject,
      createdAt: userIdentities.createdAt,
    })
    .from(userIdentities)
    .where(eq(userIdentities.userId, userId))
    .orderBy(userIdentities.createdAt)
    .all();
}

/**
 * Adds a sign-in method to an account. "already" when it's this account's already; throws
 * AccountRuleError('in_use') when another account has it (they'd have to remove it there first).
 */
export function addSignInMethod(
  db: Db,
  userId: string,
  identity: { provider: AuthMode; issuer: string; subject: string; passwordHash: string | null },
): 'added' | 'already' {
  return db.transaction((tx) => {
    const existing = tx
      .select({ userId: userIdentities.userId })
      .from(userIdentities)
      .where(
        and(
          eq(userIdentities.provider, identity.provider),
          eq(userIdentities.issuer, identity.issuer),
          eq(userIdentities.subject, identity.subject),
        ),
      )
      .get();
    if (existing?.userId === userId) return 'already';
    // A temporary password (an administrator set it) can't add a way in: otherwise whoever has it
    // could link their own sign-in and keep access after the real person takes over (Codex
    // adversarial review 2026-12-09). Checked here, at the write, so a link that started before a
    // reset is refused too.
    const owner = tx
      .select({ mustChange: users.mustChangePassword, disabledAt: users.disabledAt })
      .from(users)
      .where(eq(users.id, userId))
      .get();
    if (!owner || owner.disabledAt !== null) {
      throw new AccountRuleError('disabled', msg('server.accounts.turnedOff'));
    }
    if (owner.mustChange) {
      throw new AccountRuleError('must_change_password', msg('server.accounts.changePasswordFirst'));
    }
    if (existing) {
      throw new AccountRuleError(
        'in_use',
        identity.provider === 'local' ? msg('server.accounts.usernameTaken') : msg('server.accounts.signInInUse'),
      );
    }
    if (identity.provider === 'local') {
      const hasLocal = tx
        .select({ id: userIdentities.id })
        .from(userIdentities)
        .where(and(eq(userIdentities.userId, userId), eq(userIdentities.provider, 'local')))
        .get();
      if (hasLocal) throw new AccountRuleError('has_password', msg('server.accounts.hasPassword'));
    }
    tx.insert(userIdentities)
      .values({ userId, ...identity })
      .run();
    return 'added';
  });
}

/**
 * Removes one of the account's sign-in methods, as long as one that works now (`usable`) is
 * left. Signs the account out everywhere except `keepSessionToken`, so a sign-in someone else
 * may have (a lost phone's Google account) stops working at once.
 */
export function removeSignInMethod(
  db: Db,
  userId: string,
  identityId: string,
  usable: (m: SignInMethodRow) => boolean,
  keepSessionToken: string | null,
): void {
  db.transaction((tx) => {
    const mine = listSignInMethods(tx as unknown as Db, userId);
    const target = mine.find((m) => m.id === identityId);
    if (!target) throw new AccountRuleError('not_found', msg('server.accounts.noSuchMethod'));
    if (!mine.some((m) => m.id !== identityId && usable(m))) {
      throw new AccountRuleError('last_method', msg('server.accounts.lastMethod'));
    }
    tx.delete(userIdentities).where(eq(userIdentities.id, identityId)).run();
    const keep = keepSessionToken ? sha256(keepSessionToken) : null;
    tx.delete(sessions)
      .where(keep ? and(eq(sessions.userId, userId), ne(sessions.tokenHash, keep)) : eq(sessions.userId, userId))
      .run();
  });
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

/**
 * Returns the session's user, sliding the expiry forward; null if missing/expired/disabled.
 * `slideAfter`: how stale `lastSeenAt` may get before it's written (shorter on the demo, whose
 * idle timeout reads it: Codex review #41).
 */
export function userForSession(db: Db, token: string, days: number, slideAfter = SLIDE_AFTER): AuthUser | null {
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
  if (now - row.session.lastSeenAt > slideAfter) {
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

// --- Your signed-in browsers --------------------------------------------------

export interface SessionRow {
  id: string;
  method: 'local' | 'oidc' | 'trusted_header';
  userAgent: string | null;
  createdAt: number;
  lastSeenAt: number;
  /** The browser asking right now. */
  current: boolean;
}

/** A person's own live sessions, newest use first. */
export function listSessions(db: Db, userId: string, currentToken: string | null): SessionRow[] {
  const now = Date.now();
  const current = currentToken ? sha256(currentToken) : null;
  return db
    .select()
    .from(sessions)
    .where(eq(sessions.userId, userId))
    .all()
    .filter((s) => s.expiresAt > now)
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
    .map((s) => ({
      id: s.id,
      method: s.method,
      userAgent: s.userAgent,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      current: s.tokenHash === current,
    }));
}

/** Signs one of their own browsers out. False if it isn't theirs (or is already gone). */
export function revokeSession(db: Db, userId: string, sessionId: string): boolean {
  return (
    db
      .delete(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)))
      .run().changes > 0
  );
}

/** Signs out every browser but the one asking (all of them when `keepToken` is null). */
export function signOutOtherSessions(db: Db, userId: string, keepToken: string | null): number {
  const keep = keepToken ? sha256(keepToken) : null;
  return db
    .delete(sessions)
    .where(keep ? and(eq(sessions.userId, userId), ne(sessions.tokenHash, keep)) : eq(sessions.userId, userId))
    .run().changes;
}
