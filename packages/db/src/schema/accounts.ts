// §2 Accounts & settings

import {
  COLLECTION_KINDS,
  IDENTITY_PROVIDERS,
  INVITE_ROLES,
  MEMBERSHIP_ROLES,
  type TokenScope,
  UNIT_SYSTEMS,
} from '@railtally/shared';
import { sql } from 'drizzle-orm';
import { type AnySQLiteColumn, index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { autoChecks, bool, createdAt, id, json, updatedAt } from './helpers.ts';

export const users = sqliteTable(
  'users',
  {
    id: id(),
    displayName: text().notNull(),
    email: text(),
    isInstanceAdmin: bool(),
    /** Set when an administrator made the account or set a temporary password; cleared when they pick their own. */
    mustChangePassword: bool(),
    lastLoginAt: integer(),
    disabledAt: integer(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [...autoChecks('users', t)],
);

export const collections = sqliteTable(
  'collections',
  {
    id: id(),
    name: text().notNull(),
    kind: text({ enum: COLLECTION_KINDS }).notNull().default('personal'),
    baseCurrency: text().notNull(),
    units: text({ enum: UNIT_SYSTEMS }).notNull().default('imperial'),
    timezone: text().notNull().default('UTC'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdBy: text().references((): AnySQLiteColumn => users.id),
    version: integer().notNull().default(1),
    deletedAt: integer(),
  },
  (t) => [...autoChecks('collections', t)],
);

/** ★ Standard columns for collection-scoped user data (docs §1.1). */
export const standardColumns = () => ({
  id: id(),
  collectionId: text()
    .notNull()
    .references(() => collections.id),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  createdBy: text().references(() => users.id),
  version: integer().notNull().default(1),
  deletedAt: integer(),
});

export const userIdentities = sqliteTable(
  'user_identities',
  {
    id: id(),
    userId: text()
      .notNull()
      .references(() => users.id),
    provider: text({ enum: IDENTITY_PROVIDERS }).notNull(),
    /** OIDC issuer URL; empty string for providers without one (keeps the unique index simple). */
    issuer: text().notNull().default(''),
    subject: text().notNull(),
    passwordHash: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...autoChecks('user_identities', t),
    uniqueIndex('user_identities_subject_uq').on(t.provider, t.issuer, t.subject),
    index('user_identities_user_idx').on(t.userId),
  ],
);

/**
 * Browser login sessions (local password and OIDC). Trusted-header logins don't
 * need one: the proxy vouches for every request. Deleting a row logs that browser out.
 */
export const sessions = sqliteTable(
  'sessions',
  {
    id: id(),
    userId: text()
      .notNull()
      .references(() => users.id),
    /** SHA-256 of the cookie value. The cookie value itself is never stored. */
    tokenHash: text().notNull().unique(),
    /** How the user logged in: `local` or `oidc`. */
    method: text({ enum: IDENTITY_PROVIDERS }).notNull(),
    userAgent: text(),
    createdAt: createdAt(),
    lastSeenAt: integer().notNull(),
    expiresAt: integer().notNull(),
  },
  (t) => [
    ...autoChecks('sessions', t),
    index('sessions_user_idx').on(t.userId),
    index('sessions_expires_idx').on(t.expiresAt),
  ],
);

/**
 * Two-step sign-in for password logins (an authenticator app). One row per user. `enabled_at`
 * stays null until they type a first correct code, so a half-finished setup never locks anyone out.
 */
export const userTotp = sqliteTable(
  'user_totp',
  {
    id: id(),
    userId: text()
      .notNull()
      .references(() => users.id),
    /** Base32 shared secret (RFC 6238). Plain text, like the database itself: whoever can read the file has everything anyway. */
    secret: text().notNull(),
    enabledAt: integer(),
    /** The 30-second step of the last code accepted, so one code can't be used twice. */
    lastStep: integer(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [...autoChecks('user_totp', t), uniqueIndex('user_totp_user_uq').on(t.userId)],
);

/** One-time codes for when the phone is lost. Only a SHA-256 of each is kept. */
export const userRecoveryCodes = sqliteTable(
  'user_recovery_codes',
  {
    id: id(),
    userId: text()
      .notNull()
      .references(() => users.id),
    codeHash: text().notNull(),
    usedAt: integer(),
    createdAt: createdAt(),
  },
  (t) => [...autoChecks('user_recovery_codes', t), index('user_recovery_codes_user_idx').on(t.userId)],
);

export const memberships = sqliteTable(
  'memberships',
  {
    id: id(),
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    userId: text()
      .notNull()
      .references(() => users.id),
    role: text({ enum: MEMBERSHIP_ROLES }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...autoChecks('memberships', t),
    uniqueIndex('memberships_uq').on(t.collectionId, t.userId),
    // Every request looks up the signed-in person's memberships (L2 review E7).
    index('memberships_user_idx').on(t.userId),
  ],
);

/** People who own items but may not log in (club members, lenders). */
export const members = sqliteTable(
  'members',
  {
    ...standardColumns(),
    name: text().notNull(),
    userId: text().references(() => users.id),
    contactNote: text(),
  },
  (t) => [...autoChecks('members', t), index('members_collection_idx').on(t.collectionId)],
);

export const apiTokens = sqliteTable(
  'api_tokens',
  {
    id: id(),
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    userId: text()
      .notNull()
      .references(() => users.id),
    name: text().notNull(),
    tokenPrefix: text().notNull(),
    /** SHA-256 of the token. The token itself is shown once and never stored. */
    tokenHash: text().notNull().unique(),
    scopes: json<TokenScope[]>().notNull(),
    lastUsedAt: integer(),
    expiresAt: integer(),
    revokedAt: integer(),
    createdAt: createdAt(),
  },
  (t) => [...autoChecks('api_tokens', t), index('api_tokens_collection_idx').on(t.collectionId)],
);

/** Key/value settings. collection_id null = install-wide. Known keys are declared in core. */
/**
 * An invite link to join a collection (decided 2026-11-28). Only the SHA-256 of the link's
 * secret is stored. A link works once, until it expires (7 days) or is revoked.
 */
export const invites = sqliteTable(
  'invites',
  {
    id: id(),
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    role: text({ enum: INVITE_ROLES }).notNull(),
    tokenHash: text().notNull().unique(),
    createdBy: text()
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    expiresAt: integer().notNull(),
    usedAt: integer(),
    usedBy: text().references(() => users.id),
    revokedAt: integer(),
  },
  (t) => [...autoChecks('invites', t), index('invites_collection_idx').on(t.collectionId)],
);

/**
 * A person's own preferences (decided 2026-11-27), e.g. the items list's column order. They
 * follow the account to every device and collection. Known keys and their shapes are declared
 * in core `preferences.ts`; nothing else invents keys.
 */
export const userPreferences = sqliteTable(
  'user_preferences',
  {
    id: id(),
    userId: text()
      .notNull()
      .references(() => users.id),
    key: text().notNull(),
    value: json<unknown>().notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [...autoChecks('user_preferences', t), uniqueIndex('user_preferences_user_key_uq').on(t.userId, t.key)],
);

/** Demo installs only: one visitor's temporary account and collection (docs §2 demo_sandboxes). */
export const demoSandboxes = sqliteTable(
  'demo_sandboxes',
  {
    id: id(),
    userId: text()
      .notNull()
      .references(() => users.id),
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    createdAt: createdAt(),
    expiresAt: integer().notNull(),
    /** When a visitor was given it; null while it waits, ready, in the pool. */
    claimedAt: integer(),
  },
  (t) => [
    ...autoChecks('demo_sandboxes', t),
    uniqueIndex('demo_sandboxes_user_uq').on(t.userId),
    index('demo_sandboxes_expires_idx').on(t.expiresAt),
  ],
);

/**
 * Demo installs only: demo starts per day and place (docs §2 demo_visits). No address is ever
 * stored; '' means unknown, so the unique index holds.
 */
export const demoVisits = sqliteTable(
  'demo_visits',
  {
    id: id(),
    day: text().notNull(),
    country: text().notNull().default(''),
    region: text().notNull().default(''),
    count: integer().notNull().default(0),
  },
  (t) => [...autoChecks('demo_visits', t), uniqueIndex('demo_visits_place_uq').on(t.day, t.country, t.region)],
);

export const settings = sqliteTable(
  'settings',
  {
    id: id(),
    collectionId: text().references(() => collections.id),
    key: text().notNull(),
    value: json<unknown>().notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...autoChecks('settings', t),
    uniqueIndex('settings_collection_key_uq').on(t.collectionId, t.key).where(sql`${t.collectionId} is not null`),
    uniqueIndex('settings_install_key_uq').on(t.key).where(sql`${t.collectionId} is null`),
  ],
);
