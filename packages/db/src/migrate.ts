import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import type { Db } from './client.ts';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));

interface Journal {
  entries: { idx: number; tag: string; when: number }[];
}

/** When each bundled migration was made (drizzle records this as `created_at` once applied). */
function journalTimes(): number[] {
  const journal = JSON.parse(readFileSync(join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf8')) as Journal;
  return journal.entries.map((e) => e.when);
}

/** The `created_at` of every migration recorded in the database. */
function appliedTimes(db: Db): number[] {
  const sqlite = db.$client;
  const table = sqlite
    .prepare("select 1 from sqlite_master where type = 'table' and name = '__drizzle_migrations'")
    .get();
  if (!table) return [];
  const rows = sqlite.prepare('select created_at as t from __drizzle_migrations').all() as { t: number | string }[];
  return rows.map((r) => Number(r.t));
}

function appliedCount(db: Db): number {
  return appliedTimes(db).length;
}

/**
 * How many migrations are waiting to run against this database; negative when it has
 * migrations this build doesn't know (made by a newer RailTally). Compares the migrations
 * themselves, not just how many there are (Codex review #12): the migrator runs the bundled
 * ones newer than the newest recorded, so a recorded one newer than all of ours means a
 * newer build changed this database.
 */
export function pendingMigrations(db: Db): number {
  const ours = journalTimes();
  const applied = appliedTimes(db);
  const newestOurs = Math.max(...ours);
  const unknown = applied.filter((t) => t > newestOurs || !ours.includes(t)).length;
  if (applied.some((t) => t > newestOurs)) return -Math.max(1, unknown);
  const newestApplied = applied.length === 0 ? Number.NEGATIVE_INFINITY : Math.max(...applied);
  return ours.filter((t) => t > newestApplied).length;
}

/** Thrown when the database was changed by a newer RailTally than this one. */
export class NewerDatabaseError extends Error {
  constructor() {
    super(
      'This database was updated by a newer version of RailTally. Install that version (or newer) again; this one would not understand the data.',
    );
  }
}

/**
 * Writes a consistent, compacted copy of the database (safe while it's open).
 * Returns the backup file path.
 */
export function backupDatabase(db: Db, backupDir: string, label: string): string {
  mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = join(backupDir, `${label}-${stamp}.sqlite`);
  db.$client.prepare('VACUUM INTO ?').run(file);
  return file;
}

/** Throws when any row points at a row that isn't there (PRAGMA foreign_key_check). */
function checkReferences(db: Db, backupPath: string | null): void {
  const dangling = db.$client.pragma('foreign_key_check') as unknown[];
  if (dangling.length > 0) {
    throw new Error(
      `The database has ${dangling.length} broken reference(s), left by a migration. Restore the pre-migration backup${backupPath ? ` (${backupPath})` : ' from the backups folder'} and report it.`,
    );
  }
}

/** How many pre-migration backups are kept (the newest; L2 review E6). */
export const PRE_MIGRATION_BACKUPS_KEPT = 5;

/** Deletes all but the newest `keep` pre-migration backups in the folder. */
export function prunePreMigrationBackups(backupDir: string, keep = PRE_MIGRATION_BACKUPS_KEPT): string[] {
  let names: string[];
  try {
    names = readdirSync(backupDir);
  } catch {
    return [];
  }
  // pre-migration-<migrations applied, 4 digits>-<ISO time>: name order is age order.
  const old = names
    .filter((n) => /^pre-migration-\d+-.*\.sqlite$/.test(n))
    .sort()
    .slice(0, -keep);
  for (const n of old) rmSync(join(backupDir, n), { force: true });
  return old;
}

export interface MigrationResult {
  applied: number;
  backupPath: string | null;
}

/**
 * Brings the database up to date. Forward-only.
 *
 * If the database already has data and migrations are pending, it is backed up
 * to `backupDir` first (docs/data-model.md §10 rule 9). Pass `backupDir: null`
 * only for throwaway databases (tests, ':memory:'). The server must not report
 * healthy until this returns.
 */
export function runMigrations(db: Db, options: { backupDir: string | null }): MigrationResult {
  const pending = pendingMigrations(db);
  // Never run on a database from a newer build: no backup would be taken and this code
  // would edit data it doesn't understand (Codex review #12).
  if (pending < 0) throw new NewerDatabaseError();
  if (pending === 0) {
    // Checked on every start, not just right after migrating (L2 review E1): a failed check
    // can't undo a migration the migrator already recorded, so without this the next start
    // would run "healthy" on damaged data. Foreign keys are enforced while the server runs, so
    // broken references can only come from a migration.
    checkReferences(db, null);
    return { applied: 0, backupPath: null };
  }

  const already = appliedCount(db);
  let backupPath: string | null = null;
  if (already > 0) {
    if (options.backupDir === null) {
      throw new Error('Refusing to migrate an existing database without a backup directory.');
    }
    backupPath = backupDatabase(db, options.backupDir, `pre-migration-${String(already).padStart(4, '0')}`);
    prunePreMigrationBackups(options.backupDir);
  }

  // SQLite can't change a CHECK or column in place, so some migrations rebuild a table
  // (create copy, move rows, drop, rename). With foreign keys on, the drop fails as soon as
  // other rows point at the table. `PRAGMA foreign_keys` is ignored inside a transaction and
  // the migrator wraps everything in one, so it's switched off here, before it starts; then
  // foreign_key_check proves nothing was left dangling (SQLite's documented procedure).
  const sqlite = db.$client;
  sqlite.pragma('foreign_keys = OFF');
  try {
    migrate(db, { migrationsFolder: MIGRATIONS_DIR });
    checkReferences(db, backupPath);
  } finally {
    sqlite.pragma('foreign_keys = ON');
  }
  return { applied: pending, backupPath };
}
