// Reset and restore clean-up (pre-beta review 7h): a reset deletes the database last, so a file
// it can't delete leaves the data openable; it deletes only RailTally's own backups; reset and
// restore both clear what the old data left in tmp.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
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
const { createArchiveService, finishInterruptedReset } = await import('../src/archive-service.ts');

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

describe('plain Codex review of 025c783', () => {
  it('never empties a folder whose name looks like an archive', async () => {
    const t = setUp();
    const odd = join(t.config.dataDir, 'archives', 'railtally-manual-20261201-100000.zip');
    mkdirSync(odd, { recursive: true });
    writeFileSync(join(odd, 'inside.txt'), 'keep me');
    await t.svc.reset({ keepBackups: false });
    expect(existsSync(join(odd, 'inside.txt'))).toBe(true);
  });

  const paths = (dataDir: string) => ({
    dataDir,
    dbPath: join(dataDir, 'railtally.sqlite'),
    attachmentsDir: join(dataDir, 'attachments'),
    log: silentLogger,
  });
  const interrupted = (dataDir: string, phase: 'moving' | 'committed' = 'moving') => {
    const m = {
      phase,
      asideDb: join(dataDir, 'railtally.sqlite.before-reset-1'),
      asideFiles: join(dataDir, 'attachments.before-reset-1'),
      remove: [join(dataDir, 'backups', 'pre-migration-0001-2026-12-01T10-00-00-000Z.sqlite')],
    };
    mkdirSync(join(dataDir, 'backups'), { recursive: true });
    writeFileSync(m.remove[0] as string, 'old backup');
    writeFileSync(join(dataDir, 'reset-in-progress.json'), JSON.stringify(m));
    return m;
  };

  it('finishes at the next start a reset cut off after the database was moved aside', async () => {
    const { dataDir } = tempConfig();
    const m = interrupted(dataDir);
    writeFileSync(m.asideDb, 'old database');
    mkdirSync(join(dataDir, 'attachments'));
    writeFileSync(join(dataDir, 'attachments', 'photo.jpg'), 'old photo');
    // Stopped again after deleting the old database (the marker couldn't be cleared): the next
    // start must still finish it, not put the old photos back.
    locked.remove = /reset-in-progress\.json$/;
    await expect(finishInterruptedReset(paths(dataDir))).rejects.toMatchObject({ code: 'EBUSY' });
    expect(existsSync(m.asideDb)).toBe(false);
    expect(JSON.parse(readFileSync(join(dataDir, 'reset-in-progress.json'), 'utf8')).phase).toBe('committed');
    // As if the stop came before the old photos were deleted.
    mkdirSync(m.asideFiles);
    writeFileSync(join(m.asideFiles, 'left.jpg'), 'x');
    locked.remove = null;
    writeFileSync(join(dataDir, 'railtally.sqlite'), 'new empty database');
    await finishInterruptedReset(paths(dataDir));
    expect(readdirSync(join(dataDir, 'attachments'))).toEqual([]);
    expect([m.asideDb, m.asideFiles, ...m.remove].map((f) => existsSync(f))).toEqual([false, false, false]);
    expect(existsSync(join(dataDir, 'reset-in-progress.json'))).toBe(false);
  });

  it('finishes a reset that was deleting what it moved aside, even with the old database gone', async () => {
    const { dataDir } = tempConfig();
    const m = interrupted(dataDir, 'committed');
    writeFileSync(join(dataDir, 'railtally.sqlite'), 'new empty database');
    mkdirSync(join(dataDir, 'attachments'));
    mkdirSync(m.asideFiles);
    writeFileSync(join(m.asideFiles, 'photo.jpg'), 'old photo');
    await finishInterruptedReset(paths(dataDir));
    expect(readdirSync(join(dataDir, 'attachments'))).toEqual([]);
    expect([m.asideFiles, ...m.remove].map((f) => existsSync(f))).toEqual([false, false]);
    expect(existsSync(join(dataDir, 'reset-in-progress.json'))).toBe(false);
  });

  it('stops startup, keeping the marker, when the files can’t be put back', async () => {
    const { dataDir } = tempConfig();
    const m = interrupted(dataDir);
    writeFileSync(join(dataDir, 'railtally.sqlite'), 'database');
    mkdirSync(m.asideFiles);
    writeFileSync(join(m.asideFiles, 'photo.jpg'), 'photo');
    mkdirSync(join(dataDir, 'attachments'));
    writeFileSync(join(dataDir, 'attachments', 'other.jpg'), 'something');
    await expect(finishInterruptedReset(paths(dataDir))).rejects.toThrow(/put .* back/);
    expect(existsSync(join(dataDir, 'reset-in-progress.json'))).toBe(true);
  });

  it('puts the files back at the next start when the database was never moved', async () => {
    const { dataDir } = tempConfig();
    const m = interrupted(dataDir);
    writeFileSync(join(dataDir, 'railtally.sqlite'), 'database');
    mkdirSync(m.asideFiles);
    writeFileSync(join(m.asideFiles, 'photo.jpg'), 'photo');
    await finishInterruptedReset(paths(dataDir));
    expect(existsSync(join(dataDir, 'attachments', 'photo.jpg'))).toBe(true);
    expect(existsSync(join(dataDir, 'railtally.sqlite'))).toBe(true);
    expect(existsSync(m.remove[0] as string)).toBe(true);
    expect(existsSync(join(dataDir, 'reset-in-progress.json'))).toBe(false);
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
