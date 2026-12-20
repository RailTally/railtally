// API tokens for MCP clients and scripts: `Authorization: Bearer rt_…`.
//
// - Each token belongs to one user AND one collection.
// - Scopes are a level: read ⊂ write:draft ⊂ write. Stored expanded, so checks are a
//   simple "is it in the list".
// - A token never exceeds its owner's current role: a viewer's token is read-only, and
//   removing someone from a collection kills their tokens for it immediately.
// - Only a SHA-256 of the token is stored; the token is shown once, at creation.

import { type Db, schema } from '@railtally/db';
import type { TokenScope } from '@railtally/shared';
import { and, count, desc, eq, gt, isNull, or } from 'drizzle-orm';
import type { AuthUser } from './accounts.ts';
import { randomToken, sha256 } from './tokens.ts';

const { apiTokens, users, memberships, collections } = schema;

export const TOKEN_PREFIX = 'rt_';
export const SCOPE_LEVELS = ['read', 'write:draft', 'write'] as const;
export type ScopeLevel = (typeof SCOPE_LEVELS)[number];
export const MAX_ACTIVE_TOKENS_PER_USER = 50;

/** Only bump last_used_at when it's this stale, so every API call isn't a write. */
const TOUCH_AFTER = 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

export function scopesForLevel(level: ScopeLevel): TokenScope[] {
  return SCOPE_LEVELS.slice(0, SCOPE_LEVELS.indexOf(level) + 1) as TokenScope[];
}

/** What each membership role may ever do through a token. */
const ROLE_CEILING: Record<'owner' | 'editor' | 'viewer', ScopeLevel> = {
  owner: 'write',
  editor: 'write',
  viewer: 'read',
};

export function maxLevelForRole(role: keyof typeof ROLE_CEILING): ScopeLevel {
  return ROLE_CEILING[role];
}

export interface TokenAccess {
  tokenId: string;
  collectionId: string;
  scopes: TokenScope[];
}

export interface TokenSummary {
  id: string;
  name: string;
  prefix: string;
  collectionId: string;
  collectionName: string;
  scopes: TokenScope[];
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number | null;
  revokedAt: number | null;
}

export function membershipsFor(db: Db, userId: string) {
  return db
    .select({ collectionId: memberships.collectionId, role: memberships.role, name: collections.name })
    .from(memberships)
    .innerJoin(collections, eq(collections.id, memberships.collectionId))
    .where(and(eq(memberships.userId, userId), isNull(collections.deletedAt)))
    .all();
}

export function activeTokenCount(db: Db, userId: string): number {
  return (
    db
      .select({ n: count() })
      .from(apiTokens)
      // Expired tokens don't count: the Settings screen doesn't show them, so they can't be revoked there.
      .where(
        and(
          eq(apiTokens.userId, userId),
          isNull(apiTokens.revokedAt),
          or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, Date.now())),
        ),
      )
      .get()?.n ?? 0
  );
}

/** Tokens still working that never expire (for the Security check). */
export function tokensWithoutExpiryCount(db: Db): number {
  return (
    db
      .select({ n: count() })
      .from(apiTokens)
      .where(and(isNull(apiTokens.revokedAt), isNull(apiTokens.expiresAt)))
      .get()?.n ?? 0
  );
}

export function createApiToken(
  db: Db,
  opts: { userId: string; collectionId: string; name: string; level: ScopeLevel; expiresInDays: number | null },
): { token: string; summary: TokenSummary } {
  const token = `${TOKEN_PREFIX}${randomToken()}`;
  const now = Date.now();
  const row = db
    .insert(apiTokens)
    .values({
      collectionId: opts.collectionId,
      userId: opts.userId,
      name: opts.name,
      tokenPrefix: token.slice(0, 11), // "rt_" + 8 characters: enough to recognize, useless to guess
      tokenHash: sha256(token),
      scopes: scopesForLevel(opts.level),
      expiresAt: opts.expiresInDays === null ? null : now + opts.expiresInDays * DAY,
      createdAt: now,
    })
    .returning()
    .get();
  const summary = listApiTokens(db, opts.userId).find((t) => t.id === row.id);
  if (!summary) throw new Error('token vanished after insert');
  return { token, summary };
}

export function listApiTokens(db: Db, userId: string): TokenSummary[] {
  return db
    .select({
      id: apiTokens.id,
      name: apiTokens.name,
      prefix: apiTokens.tokenPrefix,
      collectionId: apiTokens.collectionId,
      collectionName: collections.name,
      scopes: apiTokens.scopes,
      createdAt: apiTokens.createdAt,
      lastUsedAt: apiTokens.lastUsedAt,
      expiresAt: apiTokens.expiresAt,
      revokedAt: apiTokens.revokedAt,
    })
    .from(apiTokens)
    .innerJoin(collections, eq(collections.id, apiTokens.collectionId))
    .where(eq(apiTokens.userId, userId))
    .orderBy(desc(apiTokens.createdAt))
    .all();
}

/** Revokes one of the user's own tokens. Returns its collection, or null if not found/already revoked. */
export function revokeApiToken(db: Db, userId: string, tokenId: string): { collectionId: string } | null {
  const row = db
    .update(apiTokens)
    .set({ revokedAt: Date.now() })
    .where(and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)))
    .returning({ collectionId: apiTokens.collectionId })
    .get();
  return row ?? null;
}

/** Checks a presented token. Null for anything wrong: unknown, revoked, expired, owner disabled or removed. */
/**
 * What a token may do right now, by its id: null once it's revoked or expired, its owner is
 * disabled or no longer a member. Asked again before a write that waited on the network.
 */
export function tokenScopesNow(db: Db, tokenId: string): TokenScope[] | null {
  const row = db
    .select({ token: apiTokens, user: users, role: memberships.role })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .innerJoin(
      memberships,
      and(eq(memberships.userId, apiTokens.userId), eq(memberships.collectionId, apiTokens.collectionId)),
    )
    .where(eq(apiTokens.id, tokenId))
    .get();
  if (!row || row.token.revokedAt !== null || row.user.disabledAt !== null) return null;
  if (row.token.expiresAt !== null && row.token.expiresAt <= Date.now()) return null;
  const allowed = scopesForLevel(maxLevelForRole(row.role));
  return row.token.scopes.filter((s) => allowed.includes(s));
}

export function authenticateApiToken(db: Db, token: string): { user: AuthUser; access: TokenAccess } | null {
  if (!token.startsWith(TOKEN_PREFIX) || token.length > 200) return null;
  const row = db
    .select({ token: apiTokens, user: users, role: memberships.role })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .innerJoin(
      memberships,
      and(eq(memberships.userId, apiTokens.userId), eq(memberships.collectionId, apiTokens.collectionId)),
    )
    .where(eq(apiTokens.tokenHash, sha256(token)))
    .get();
  const now = Date.now();
  if (!row || row.token.revokedAt !== null || row.user.disabledAt !== null) return null;
  if (row.token.expiresAt !== null && row.token.expiresAt <= now) return null;

  const allowed = scopesForLevel(maxLevelForRole(row.role));
  const scopes = row.token.scopes.filter((s) => allowed.includes(s));

  if (row.token.lastUsedAt === null || now - row.token.lastUsedAt > TOUCH_AFTER) {
    db.update(apiTokens).set({ lastUsedAt: now }).where(eq(apiTokens.id, row.token.id)).run();
  }
  return {
    user: {
      id: row.user.id,
      displayName: row.user.displayName,
      email: row.user.email,
      isInstanceAdmin: row.user.isInstanceAdmin,
      mustChangePassword: row.user.mustChangePassword,
    },
    access: { tokenId: row.token.id, collectionId: row.token.collectionId, scopes },
  };
}
