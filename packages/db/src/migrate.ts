import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import type { Db } from './client.ts';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));

interface Journal {
  entries: { idx: number; tag: string }[];
}

function journalLength(): number {
  const journal = JSON.parse(readFileSync(join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf8')) as Journal;
  return journal.entries.length;
}

function appliedCount(db: Db): number {
  const sqlite = db.$client;
  const table = sqlite
    .prepare("select 1 from sqlite_master where type = 'table' and name = '__drizzle_migrations'")
    .get();
  if (!table) return 0;
  const row = sqlite.prepare('select count(*) as n from __drizzle_migrations').get() as { n: number };
  return row.n;
}

/** How many migrations are waiting to run against this database. */
export function pendingMigrations(db: Db): number {
  return journalLength() - appliedCount(db);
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
  if (pending <= 0) return { applied: 0, backupPath: null };

  const already = appliedCount(db);
  let backupPath: string | null = null;
  if (already > 0) {
    if (options.backupDir === null) {
      throw new Error('Refusing to migrate an existing database without a backup directory.');
    }
    backupPath = backupDatabase(db, options.backupDir, `pre-migration-${String(already).padStart(4, '0')}`);
  }

  migrate(db, { migrationsFolder: MIGRATIONS_DIR });
  return { applied: pending, backupPath };
}
