import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type Db, openDatabase, pendingMigrations, runMigrations } from '../src/index.ts';

const dirs: string[] = [];
const open: Db[] = [];

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'railtally-test-'));
  dirs.push(dir);
  return dir;
}
function openTracked(path: string) {
  const db = openDatabase(path);
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open.splice(0)) if (db.$client.open) db.$client.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Pretend the newest migration hasn't run yet, so there is something pending. */
function rollBackLastMigrationRecord(db: Db) {
  db.$client.exec(`
    drop table search_index;
    drop table search_codes;
    delete from __drizzle_migrations where created_at = (select max(created_at) from __drizzle_migrations);
  `);
}

describe('runMigrations', () => {
  it('migrates a new database without a backup, then has nothing pending', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    const first = runMigrations(db, { backupDir: join(dir, 'backups') });
    expect(first.applied).toBeGreaterThanOrEqual(2);
    expect(first.backupPath).toBeNull();
    expect(pendingMigrations(db)).toBe(0);
    expect(runMigrations(db, { backupDir: join(dir, 'backups') })).toEqual({ applied: 0, backupPath: null });
  });

  it('runs in WAL mode on a file database', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    expect(db.$client.pragma('journal_mode', { simple: true })).toBe('wal');
  });

  it('backs up an existing database before applying pending migrations', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    runMigrations(db, { backupDir: null });
    db.$client
      .prepare(
        "insert into users (id, display_name, is_instance_admin, created_at, updated_at) values ('u1', 'Test User', 0, 0, 0)",
      )
      .run();
    rollBackLastMigrationRecord(db);

    const result = runMigrations(db, { backupDir: join(dir, 'backups') });
    expect(result.applied).toBe(1);
    const backupPath = result.backupPath;
    if (backupPath === null) throw new Error('expected a backup to be written');
    expect(existsSync(backupPath)).toBe(true);

    // The backup is the state *before* the migration, with the data intact.
    const backup = openTracked(backupPath);
    expect(pendingMigrations(backup)).toBe(1);
    expect(backup.$client.prepare('select display_name from users').get()).toEqual({ display_name: 'Test User' });
    expect(pendingMigrations(db)).toBe(0);
  });

  it('refuses to migrate an existing database without a backup directory', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    runMigrations(db, { backupDir: null });
    rollBackLastMigrationRecord(db);
    expect(() => runMigrations(db, { backupDir: null })).toThrow(/without a backup/);
  });
});
