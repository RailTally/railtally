// A demo promises visitors' sandboxes are deleted: no copy of the database may outlive them
// (pre-beta review, 2026-12-10). No scheduled archives, and the pre-migration copy is removed once
// the migration has worked. A normal install keeps both.

import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIGRATIONS_DIR, openDatabase, runMigrations } from '@railtally/db';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveError } from '../src/archive.ts';
import { createArchiveService } from '../src/archive-service.ts';
import type { Config } from '../src/config.ts';
import { silentLogger } from '../src/logger.ts';
import { archivesScheduled, startServer } from '../src/server.ts';
import { tempConfig } from './helpers.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const DEMO = {
  maxSandboxes: 5,
  idleMinutes: 120,
  maxHours: 24,
  perHour: 10,
  pool: 0,
  geoFile: join(tmpdir(), 'no-geo.mmdb'),
};

/** A database one migration behind, with a row in it, so starting up backs it up first. */
function oneMigrationBehind(config: Config) {
  const older = mkdtempSync(join(tmpdir(), 'railtally-migrations-'));
  cleanups.push(() => rmSync(older, { recursive: true, force: true }));
  cpSync(MIGRATIONS_DIR, older, { recursive: true });
  const journalPath = join(older, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: unknown[] };
  journal.entries = journal.entries.slice(0, -1);
  writeFileSync(journalPath, JSON.stringify(journal));
  const db = openDatabase(config.dbPath);
  migrate(db, { migrationsFolder: older });
  const now = Date.now();
  db.$client
    .prepare(
      "insert into collections (id, name, base_currency, created_at, updated_at) values ('c1', 'T', 'USD', ?, ?)",
    )
    .run(now, now);
  db.$client.close();
}

const preMigrationCopies = (config: Config) => {
  try {
    return readdirSync(config.backupDir).filter((f) => f.startsWith('pre-migration-'));
  } catch {
    return [];
  }
};

describe('demo retention', () => {
  it('runs no archive schedule on a demo, and does elsewhere', () => {
    expect(archivesScheduled({ demo: DEMO })).toBe(false);
    expect(archivesScheduled({ demo: null })).toBe(true);
  });

  it('removes the pre-migration copy on a demo once the migration worked', async () => {
    const config = tempConfig({ demo: DEMO });
    oneMigrationBehind(config);
    const server = await startServer(config, { log: silentLogger, seed: null });
    cleanups.push(() => server.close());
    expect(server.health().status).toBe('ready');
    expect(preMigrationCopies(config)).toEqual([]);
  });

  it('keeps it on a normal install', async () => {
    const config = tempConfig();
    oneMigrationBehind(config);
    const server = await startServer(config, { log: silentLogger, seed: null });
    cleanups.push(() => server.close());
    expect(preMigrationCopies(config)).toHaveLength(1);
  });

  it('deletes archives and database copies left from before, at start', async () => {
    const config = tempConfig({ demo: DEMO });
    const archives = join(config.dataDir, 'archives');
    mkdirSync(archives, { recursive: true });
    mkdirSync(config.backupDir, { recursive: true });
    writeFileSync(join(archives, 'railtally-scheduled-20261209-030205.zip'), 'old');
    writeFileSync(join(archives, 'notes.txt'), 'not ours');
    writeFileSync(join(archives, 'railtally-export.zip'), 'saved by hand');
    // What an archive cut short leaves (Codex adversarial review of c99b66d).
    writeFileSync(join(archives, 'railtally-scheduled-20261210-030114-1a2b3c4d.zip.part'), 'half');
    writeFileSync(join(archives, '.snapshot-123-1765335674000.sqlite'), 'visitor rows');
    // Before 8689d25 an unfinished zip had no random part.
    writeFileSync(join(archives, 'railtally-scheduled-20261205-030424.zip.part'), 'half');
    writeFileSync(join(config.backupDir, 'pre-migration-0019-2026-12-04T16-00-12-573Z.sqlite'), 'old');
    const server = await startServer(config, { log: silentLogger, seed: null });
    cleanups.push(() => server.close());
    await vi.waitFor(() => expect(readdirSync(archives).sort()).toEqual(['notes.txt', 'railtally-export.zip']));
    expect(preMigrationCopies(config)).toEqual([]);
  });

  it("never deletes copies in a folder outside the demo's data folder (it may be shared)", async () => {
    const shared = mkdtempSync(join(tmpdir(), 'railtally-shared-backups-'));
    cleanups.push(() => rmSync(shared, { recursive: true, force: true }));
    const another = join(shared, 'pre-migration-0019-2026-12-04T16-00-12-573Z.sqlite');
    writeFileSync(another, "another install's copy");
    const config = tempConfig({ demo: DEMO, backupDir: shared });
    const lines: string[] = [];
    const log = { info: (m: string) => lines.push(m), error: () => {} };
    const server = await startServer(config, { log, seed: null });
    cleanups.push(() => server.close());
    await vi.waitFor(() => expect(lines.some((l) => l.includes('outside the data folder'))).toBe(true));
    expect(readdirSync(shared)).toEqual(['pre-migration-0019-2026-12-04T16-00-12-573Z.sqlite']);
  });

  it('follows links: a backup folder linked to a shared one is left alone (Codex review of 7b682e5)', async () => {
    const shared = mkdtempSync(join(tmpdir(), 'railtally-shared-backups-'));
    cleanups.push(() => rmSync(shared, { recursive: true, force: true }));
    writeFileSync(join(shared, 'pre-migration-0019-2026-12-04T16-00-12-573Z.sqlite'), "another install's copy");
    const config = tempConfig({ demo: DEMO });
    symlinkSync(shared, config.backupDir, 'junction');
    const lines: string[] = [];
    const server = await startServer(config, { log: { info: (m) => lines.push(m), error: () => {} }, seed: null });
    cleanups.push(() => server.close());
    await vi.waitFor(() => expect(lines.some((l) => l.includes('outside the data folder'))).toBe(true));
    expect(readdirSync(shared)).toHaveLength(1);
  });

  it('clears copies kept straight in the data folder too', async () => {
    const config = tempConfig({ demo: DEMO });
    const config2 = { ...config, backupDir: config.dataDir };
    writeFileSync(join(config.dataDir, 'pre-migration-0019-2026-12-04T16-00-12-573Z.sqlite'), 'old');
    writeFileSync(join(config.dataDir, 'pre-migration-manual.sqlite'), 'named by hand');
    const server = await startServer(config2, { log: silentLogger, seed: null });
    cleanups.push(() => server.close());
    await vi.waitFor(() =>
      expect(readdirSync(config.dataDir).filter((n) => n.startsWith('pre-migration-'))).toEqual([
        'pre-migration-manual.sqlite',
      ]),
    );
  });

  it('refuses to write an archive on a demo (manual, before a reset)', async () => {
    const config = tempConfig({ demo: DEMO });
    const db = openDatabase(config.dbPath);
    runMigrations(db, { backupDir: null });
    cleanups.push(() => db.$client.close());
    const svc = createArchiveService({
      demo: true,
      dataDir: config.dataDir,
      dbPath: config.dbPath,
      attachmentsDir: config.attachmentsDir,
      backupDir: config.backupDir,
      version: 'test',
      log: silentLogger,
      getDb: () => db,
      reopen: async (swap) => swap(),
      afterReset: () => undefined,
    });
    await expect(svc.create()).rejects.toThrow(ArchiveError);
    await expect(svc.create()).rejects.toMatchObject({ key: 'server.archives.demo' });
    await expect(svc.reset({ keepBackups: true })).rejects.toMatchObject({ key: 'server.archives.demo' });
  });
});
