// Who is in a collection, and invite links (decided 2026-11-28; multi-collection batch 2).
//
//  - Roles: owner (everything, incl. people and permanent delete), editor (change items and
//    lists), viewer (look only). A collection always keeps at least one owner.
//  - Owners invite with a link (editor or viewer; works once, expires after 7 days, can be
//    revoked; only its SHA-256 is stored) or add someone who already has an account.
//  - Anyone can leave a collection, except its last owner.

import { type Message, type MessageKey, type MessageParams, msg } from '@railtally/core';
import type { Db } from '@railtally/db';
import { collections, invites, memberships, userIdentities, users } from '@railtally/db/schema';
import { and, count, eq, isNull } from 'drizzle-orm';
import type { AuthUser } from './accounts.ts';
import { randomToken, sha256 } from './tokens.ts';

export type Role = 'owner' | 'editor' | 'viewer';
export const INVITE_DAYS = 7;

export class PeopleError extends Error {
  readonly status: 400 | 403 | 404 | 409;
  readonly code: string;
  /** The message's key in core.json (server.people.*), so the screen can translate it. */
  readonly messageKey: MessageKey;
  readonly params: MessageParams;
  constructor(code: string, message: Message, status: 400 | 403 | 404 | 409 = 400) {
    super(message.text);
    this.code = code;
    this.status = status;
    this.messageKey = message.key;
    this.params = message.params;
  }
}

export interface MemberRow {
  userId: string;
  displayName: string;
  email: string | null;
  role: Role;
  /** How they sign in: local, oidc, trusted_header. */
  signIn: string[];
}

export function roleIn(db: Db, collectionId: string, userId: string): Role | null {
  return (
    (db
      .select({ role: memberships.role })
      .from(memberships)
      .where(and(eq(memberships.collectionId, collectionId), eq(memberships.userId, userId)))
      .get()?.role as Role | undefined) ?? null
  );
}

export function listMembers(db: Db, collectionId: string): MemberRow[] {
  const rows = db
    .select({ userId: users.id, displayName: users.displayName, email: users.email, role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.collectionId, collectionId))
    .all();
  return rows
    .map((r) => ({
      ...r,
      role: r.role as Role,
      signIn: db
        .select({ provider: userIdentities.provider })
        .from(userIdentities)
        .where(eq(userIdentities.userId, r.userId))
        .all()
        .map((i) => i.provider),
    }))
    .sort(
      (a, b) =>
        ['owner', 'editor', 'viewer'].indexOf(a.role) - ['owner', 'editor', 'viewer'].indexOf(b.role) ||
        a.displayName.localeCompare(b.displayName),
    );
}

function ownerCount(db: Db, collectionId: string): number {
  return (
    db
      .select({ n: count() })
      .from(memberships)
      .where(and(eq(memberships.collectionId, collectionId), eq(memberships.role, 'owner')))
      .get()?.n ?? 0
  );
}

export function setRole(db: Db, collectionId: string, userId: string, role: Role): void {
  const current = roleIn(db, collectionId, userId);
  if (!current) throw new PeopleError('not_found', msg('server.people.notMember'), 404);
  if (current === 'owner' && role !== 'owner' && ownerCount(db, collectionId) <= 1) {
    throw new PeopleError('last_owner', msg('server.people.lastOwner'), 409);
  }
  db.update(memberships)
    .set({ role, updatedAt: Date.now() })
    .where(and(eq(memberships.collectionId, collectionId), eq(memberships.userId, userId)))
    .run();
}

/** Removes someone (an owner removing a member, or anyone leaving). Never the last owner. */
export function removeMember(db: Db, collectionId: string, userId: string): void {
  const current = roleIn(db, collectionId, userId);
  if (!current) throw new PeopleError('not_found', msg('server.people.notMember'), 404);
  if (current === 'owner' && ownerCount(db, collectionId) <= 1) {
    throw new PeopleError('last_owner', msg('server.people.lastOwner'), 409);
  }
  db.delete(memberships)
    .where(and(eq(memberships.collectionId, collectionId), eq(memberships.userId, userId)))
    .run();
}

export function addMember(db: Db, collectionId: string, userId: string, role: Role): void {
  if (!db.select({ id: users.id }).from(users).where(eq(users.id, userId)).get()) {
    throw new PeopleError('not_found', msg('server.people.noSuchAccount'), 404);
  }
  if (roleIn(db, collectionId, userId))
    throw new PeopleError('already_member', msg('server.people.alreadyMember'), 409);
  db.insert(memberships).values({ collectionId, userId, role }).run();
}

/** Every account on this RailTally, for "add someone who has an account". */
export function listAccounts(db: Db): { id: string; displayName: string }[] {
  return db
    .select({ id: users.id, displayName: users.displayName })
    .from(users)
    .where(isNull(users.disabledAt))
    .all()
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

// --- Invite links ----------------------------------------------------------------------

export interface InviteRow {
  id: string;
  role: 'editor' | 'viewer';
  createdAt: number;
  expiresAt: number;
  createdBy: string;
}

/** Makes a link secret; returns it once (only its hash is kept). */
export function createInvite(
  db: Db,
  collectionId: string,
  createdBy: string,
  role: 'editor' | 'viewer',
  now = Date.now(),
): { id: string; token: string; expiresAt: number } {
  const token = randomToken();
  const expiresAt = now + INVITE_DAYS * 24 * 60 * 60 * 1000;
  const row = db
    .insert(invites)
    .values({ collectionId, role, tokenHash: sha256(token), createdBy, createdAt: now, expiresAt })
    .returning({ id: invites.id })
    .get();
  return { id: row.id, token, expiresAt };
}

/** Links still waiting to be used. */
export function listOpenInvites(db: Db, collectionId: string, now = Date.now()): InviteRow[] {
  return db
    .select({
      id: invites.id,
      role: invites.role,
      createdAt: invites.createdAt,
      expiresAt: invites.expiresAt,
      createdBy: users.displayName,
    })
    .from(invites)
    .innerJoin(users, eq(users.id, invites.createdBy))
    .where(and(eq(invites.collectionId, collectionId), isNull(invites.usedAt), isNull(invites.revokedAt)))
    .all()
    .filter((i) => i.expiresAt > now) as InviteRow[];
}

export function revokeInvite(db: Db, collectionId: string, inviteId: string): void {
  db.update(invites)
    .set({ revokedAt: Date.now() })
    .where(and(eq(invites.id, inviteId), eq(invites.collectionId, collectionId)))
    .run();
}

export interface InviteView {
  collectionId: string;
  collectionName: string;
  role: 'editor' | 'viewer';
  invitedBy: string;
  /** Why it can't be used, or null when it can. */
  problem: 'used' | 'expired' | 'revoked' | null;
}

function findInviteRow(db: Db, token: string) {
  return db
    .select({
      id: invites.id,
      collectionId: invites.collectionId,
      collectionName: collections.name,
      role: invites.role,
      invitedBy: users.displayName,
      expiresAt: invites.expiresAt,
      usedAt: invites.usedAt,
      revokedAt: invites.revokedAt,
    })
    .from(invites)
    .innerJoin(collections, eq(collections.id, invites.collectionId))
    .innerJoin(users, eq(users.id, invites.createdBy))
    .where(eq(invites.tokenHash, sha256(token)))
    .get();
}

export function findInvite(db: Db, token: string, now = Date.now()): InviteView | null {
  const row = findInviteRow(db, token);
  if (!row) return null;
  return {
    collectionId: row.collectionId,
    collectionName: row.collectionName,
    role: row.role as 'editor' | 'viewer',
    invitedBy: row.invitedBy,
    problem: row.revokedAt ? 'revoked' : row.usedAt ? 'used' : row.expiresAt <= now ? 'expired' : null,
  };
}

/** Why an invite link can't be used, as an error to show. */
export function inviteProblem(problem: 'used' | 'expired' | 'revoked'): PeopleError {
  return new PeopleError(
    `invite_${problem}`,
    problem === 'expired'
      ? msg('server.people.inviteExpired')
      : problem === 'used'
        ? msg('server.people.inviteUsed')
        : msg('server.people.inviteRevoked'),
    409,
  );
}

/**
 * Uses an invite for `user` (adds them to the collection with its role). If they're already
 * in, their role isn't lowered and the link stays unused. Returns the collection id.
 */
export function acceptInvite(db: Db, token: string, user: AuthUser, now = Date.now()): string {
  const view = findInvite(db, token, now);
  if (!view) throw new PeopleError('not_found', msg('server.people.inviteInvalid'), 404);
  if (view.problem) throw inviteProblem(view.problem);
  if (roleIn(db, view.collectionId, user.id)) return view.collectionId;
  db.transaction((tx) => {
    tx.insert(memberships).values({ collectionId: view.collectionId, userId: user.id, role: view.role }).run();
    tx.update(invites)
      .set({ usedAt: now, usedBy: user.id })
      .where(eq(invites.tokenHash, sha256(token)))
      .run();
  });
  return view.collectionId;
}
