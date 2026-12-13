// What a restore reads at the moment of the swap (Codex review of 761cf9b): sign-in settings that
// changed after the lockout check refuse the restore, and a read that fails leaves the install as
// it was.

import { join } from 'node:path';
import { getInstallSetting, setInstallSetting } from '@railtally/core';
import { type Db, openDatabase, runMigrations } from '@railtally/db';
import { users } from '@railtally/db/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { createArchive } from '../src/archive.ts';
import { createArchiveService } from '../src/archive-service.ts';
import { silentLogger } from '../src/logger.ts';
import { cleanups, runCleanups, tempConfig } from './helpers.ts';

afterEach(runCleanups);

/** An install with one user, an archive of it, and a service whose swap hook runs `atClose` first. */
async function setUp(atClose: (db: Db) => Db) {
  const config = tempConfig();
  let db: Db | null = openDatabase(config.dbPath);
  runMigrations(db, { backupDir: null });
  cleanups.push(() => {
    db?.$client.close();
  });
  db.insert(users).values({ displayName: 'before', isInstanceAdmin: true }).run();
  const made = await createArchive(db, {
    attachmentsDir: config.attachmentsDir,
    folder: join(config.dataDir, 'archives'),
    label: 'manual',
    version: 'test',
  });
  db.insert(users).values({ displayName: 'after', isInstanceAdmin: true }).run();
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
      if (db) beforeClose?.(atClose(db));
      db?.$client.close();
      db = null;
      let failed: unknown = null;
      try {
        await swap();
      } catch (err) {
        failed = err;
      }
      db = openDatabase(config.dbPath);
      if (failed) throw failed;
    },
  });
  const names = () =>
    (db as Db)
      .select({ n: users.displayName })
      .from(users)
      .all()
      .map((u) => u.n)
      .sort();
  return { svc, zip: join(config.dataDir, 'archives', made.name), names, db: () => db as Db };
}

describe('restore: the moment of the swap', () => {
  it('refuses when the sign-in settings changed after the check, and changes nothing', async () => {
    const t = await setUp((db) => {
      setInstallSetting(db, 'signin', { ...getInstallSetting(db, 'signin'), sessionDays: 7 });
      return db;
    });
    await expect(t.svc.restore(t.zip)).rejects.toMatchObject({ key: 'server.archives.signInChanged' });
    expect(t.names()).toEqual(['after', 'before']);
  });

  it('leaves everything as it was when reading the ways in fails', async () => {
    const t = await setUp((_db) => {
      // A database that can't be read: readAccess throws inside beforeClose.
      const broken = openDatabase(':memory:');
      broken.$client.close();
      return broken;
    });
    await expect(t.svc.restore(t.zip)).rejects.toThrow();
    expect(t.names()).toEqual(['after', 'before']);
  });

  it('restores normally otherwise', async () => {
    const t = await setUp((db) => db);
    await t.svc.restore(t.zip);
    expect(t.names()).toEqual(['before']);
  });
});
