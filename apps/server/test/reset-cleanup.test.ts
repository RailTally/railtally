// Reset and restore clean-up (pre-beta review 7h): a reset deletes the database last, so a file
// it can't delete leaves the data openable; it deletes only RailTally's own backups; reset and
// restore both clear what the old data left in tmp.

import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Db, openDatabase, runMigrations } from '@railtally/db';
import { users } from '@railtally/db/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { silentLogger } from '../src/logger.ts';
import { cleanups, runCleanups, tempConfig } from './helpers.ts';

/** Paths that can't be moved or deleted, as a file Windows keeps locked. */
const locked = vi.hoisted(() => ({ move: null as string | null, remove: null as RegExp | null }));
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  const busy = () => Promise.reject(Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }));
  return {
    ...fs,
    rename: (from: string, to: string) =>
      locked.move !== null && String(from) === locked.move ? busy() : fs.rename(from, to),
    rm: (target: string, ...rest: unknown[]) =>
      locked.remove?.test(String(target)) ? busy() : (fs.rm as (...a: unknown[]) => Promise<void>)(target, ...rest),
  };
});

const { createArchive } = await import('../src/archive.ts');
const { createArchiveService } = await import('../src/archive-service.ts');

afterEach(() => {
  locked.move = null;
  locked.remove = null;
  runCleanups();
});

function setUp() {
  const config = tempConfig();
  let db: Db | null = openDatabase(config.dbPath);
  runMigrations(db, { backupDir: null });
  cleanups.push(() => {
    db?.$client.close();
  });
  db.insert(users).values({ displayName: 'Ann', isInstanceAdmin: true }).run();
  mkdirSync(config.attachmentsDir, { recursive: true });
  writeFileSync(join(config.attachmentsDir, 'photo.jpg'), 'x');
  const scratch = (name: string) => {
    mkdirSync(join(config.dataDir, 'tmp', name), { recursive: true });
    writeFileSync(join(config.dataDir, 'tmp', name, 'left.zip'), 'x');
    return join(config.dataDir, 'tmp', name);
  };
  const svc = createArchiveService({
    dataDir: config.dataDir,
    dbPath: config.dbPath,
    attachmentsDir: config.attachmentsDir,
    backupDir: config.backupDir,
    version: 'test',
    log: silentLogger,
    getDb: () => db,
    afterReset: () => undefined,
    reopen: async (swap, beforeClose) => {
      if (db) beforeClose?.(db);
      db?.$client.close();
      db = null;
      let failed: unknown = null;
      try {
        await swap();
      } catch (err) {
        failed = err;
      }
      db = openDatabase(config.dbPath);
      runMigrations(db, { backupDir: null });
      if (failed) throw failed;
    },
  });
  const userCount = () => (db as Db).select().from(users).all().length;
  return { config, svc, scratch, userCount, db: () => db as Db };
}

describe('reset', () => {
  it('deletes only RailTally’s own backups, and what the old data left in tmp', async () => {
    const t = setUp();
    mkdirSync(t.config.backupDir, { recursive: true });
    const backup = join(t.config.backupDir, 'pre-migration-0007-2026-12-01T10-00-00-000Z.sqlite');
    const other = join(t.config.backupDir, 'my-notes.txt');
    writeFileSync(backup, 'x');
    writeFileSync(other, 'keep me');
    const exports = t.scratch('jmri-export');
    const giveAway = t.scratch('give-away');
    await t.svc.reset({ keepBackups: false });
    expect([existsSync(backup), existsSync(other), existsSync(exports), existsSync(giveAway)]).toEqual([
      false,
      true,
      false,
      false,
    ]);
    expect(t.userCount()).toBe(0);
  });

  it('changes nothing when the files folder can’t be moved aside', async () => {
    const t = setUp();
    locked.move = t.config.attachmentsDir;
    await expect(t.svc.reset({ keepBackups: false })).rejects.toMatchObject({ code: 'EBUSY' });
    expect(t.userCount()).toBe(1);
    expect(existsSync(join(t.config.attachmentsDir, 'photo.jpg'))).toBe(true);
    expect(readdirSync(t.config.dataDir).filter((n) => n.includes('before-reset'))).toEqual([]);
  });

  it('still resets when old data can’t be deleted afterwards, and leaves it to delete by hand', async () => {
    const t = setUp();
    locked.remove = /attachments\.before-reset-\d+$/;
    await t.svc.reset({ keepBackups: false });
    expect(t.userCount()).toBe(0);
    expect(readdirSync(t.config.attachmentsDir)).toEqual([]);
    expect(readdirSync(t.config.dataDir).filter((n) => n.includes('before-reset'))).toEqual([
      expect.stringMatching(/^attachments\.before-reset-/),
    ]);
  });
});

describe('restore', () => {
  it('clears what the replaced data left in tmp', async () => {
    const t = setUp();
    const made = await createArchive(t.db(), {
      attachmentsDir: t.config.attachmentsDir,
      folder: join(t.config.dataDir, 'archives'),
      label: 'manual',
      version: 'test',
    });
    const exports = t.scratch('jmri-export');
    const giveAway = t.scratch('give-away');
    await t.svc.restore(join(t.config.dataDir, 'archives', made.name));
    expect([existsSync(exports), existsSync(giveAway)]).toEqual([false, false]);
    expect(t.userCount()).toBe(1);
  });
});
