// Archives as the server uses them: create/list/download, restore (swapping the live
// database and attachments folder), and the schedule that writes them automatically.
//
// Restore (decided 2026-11-24: replace everything):
//   1. unpack and check the archive in a temp folder next to the data, including a trial
//      migration of a copy of its database (Codex review #1)
//   2. archive the current state first ("before-restore"), so a wrong restore can be undone
//   3. stop serving (health "starting"), close the database
//   4. move the archive's database and attachments into place (the old ones are kept aside
//      until the new ones open, then removed; the before-restore archive keeps a copy)
//   5. reopen, run migrations if the archive came from an older version, serve again; if it
//      won't open, put the old database and files back and reopen those instead
//
// Reset (decided 2026-11-26, Settings → Danger zone): deletes the database and every photo
// and file, then starts empty at first-run setup. "Keep backups" first writes a
// "before-reset" archive and leaves the archives and pre-migration backups alone, so the
// reset can be undone from Settings → Backups; otherwise those are deleted too (only
// RailTally's own archive files, in case the archive folder is shared).

import { existsSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { type ArchiveScheduleValue, getInstallSetting, nextArchiveDue, setInstallSetting } from '@railtally/core';
import type { Db } from '@railtally/db';
import {
  ArchiveError,
  type ArchiveInfo,
  archivePath,
  createArchive,
  extractArchive,
  listArchives,
  type Manifest,
  pruneArchives,
} from './archive.ts';
import type { Logger } from './logger.ts';

/** Thrown by `reopen` when the database it swapped in won't open. */
export class ReopenFailed extends Error {
  constructor(cause: unknown) {
    super('The database could not be opened.', { cause });
  }
}

export interface ArchiveService {
  folder(): string;
  list(): Promise<ArchiveInfo[]>;
  create(label?: string): Promise<ArchiveInfo>;
  /** Full path of a stored archive (for download). */
  pathOf(name: string): string;
  restore(zipPath: string): Promise<Manifest>;
  /** Deletes everything and starts at first-run setup. */
  reset(options: { keepBackups: boolean }): Promise<{ archive: string | null }>;
  schedule(): ArchiveScheduleValue;
  setSchedule(value: unknown): ArchiveScheduleValue;
  nextRun(): number | null;
  /** Runs a scheduled archive if one is due. Called by a timer; exposed for tests. */
  tick(now?: number): Promise<ArchiveInfo | null>;
}

export interface ArchiveHooks {
  dataDir: string;
  dbPath: string;
  attachmentsDir: string;
  /** Pre-migration backups (deleted by a reset that doesn't keep backups). */
  backupDir: string;
  version: string;
  log: Logger;
  getDb(): Db | null;
  /**
   * Closes the database, runs `swap`, reopens it (with migrations). Health is "starting"
   * meanwhile. Throws ReopenFailed when the database won't open (health is then "failed").
   */
  reopen(swap: () => Promise<void>): Promise<void>;
  /** After a reset: open the first-run setup window again. */
  afterReset(): void;
}

export function createArchiveService(h: ArchiveHooks): ArchiveService {
  let busy = false;
  const db = () => {
    const d = h.getDb();
    if (!d) throw new ArchiveError('server.archives.stillStarting');
    return d;
  };
  const folder = () => {
    const configured = h.getDb() ? getInstallSetting(db(), 'archive.schedule').folder : null;
    return configured ? path.resolve(configured) : path.join(h.dataDir, 'archives');
  };
  const exclusive = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (busy) throw new ArchiveError('server.archives.busy');
    busy = true;
    try {
      return await fn();
    } finally {
      busy = false;
    }
  };

  const service: ArchiveService = {
    folder,
    list: () => listArchives(folder()),
    create: (label = 'manual') =>
      exclusive(() =>
        createArchive(db(), { attachmentsDir: h.attachmentsDir, folder: folder(), label, version: h.version }),
      ),
    pathOf: (name) => archivePath(folder(), name),
    schedule: () => getInstallSetting(db(), 'archive.schedule'),
    setSchedule: (value) => setInstallSetting(db(), 'archive.schedule', value),
    nextRun: () =>
      nextArchiveDue(getInstallSetting(db(), 'archive.schedule'), getInstallSetting(db(), 'archive.last_run')),

    restore: (zipPath) =>
      exclusive(async () => {
        const work = path.join(h.dataDir, `restore-${Date.now()}`);
        try {
          const manifest = await extractArchive(zipPath, work);
          const before = await createArchive(db(), {
            attachmentsDir: h.attachmentsDir,
            folder: folder(),
            label: 'before-restore',
            version: h.version,
          });
          h.log.info(`Restoring archive from ${manifest.version}; current state saved as ${before.name}`);
          const asideDb = `${h.dbPath}.before-restore-${Date.now()}`;
          const asideFiles = `${h.attachmentsDir}.before-restore-${Date.now()}`;
          const putBack = async () => {
            for (const suffix of ['', '-wal', '-shm']) await rm(`${h.dbPath}${suffix}`, { force: true });
            await rename(asideDb, h.dbPath);
            await rm(h.attachmentsDir, { recursive: true, force: true });
            if (existsSync(asideFiles)) await rename(asideFiles, h.attachmentsDir);
            else await mkdir(h.attachmentsDir, { recursive: true });
          };
          try {
            await h.reopen(async () => {
              try {
                await rename(h.dbPath, asideDb);
                for (const suffix of ['-wal', '-shm']) await rm(`${h.dbPath}${suffix}`, { force: true });
                if (existsSync(h.attachmentsDir)) await rename(h.attachmentsDir, asideFiles);
                await rename(path.join(work, 'railtally.sqlite'), h.dbPath);
                const restored = path.join(work, 'attachments');
                if (existsSync(restored)) await rename(restored, h.attachmentsDir);
                else await mkdir(h.attachmentsDir, { recursive: true });
              } catch (err) {
                // Put the old database and files back before reopening.
                if (existsSync(asideDb)) {
                  await rm(h.dbPath, { force: true });
                  await rename(asideDb, h.dbPath);
                }
                if (existsSync(asideFiles)) {
                  await rm(h.attachmentsDir, { recursive: true, force: true });
                  await rename(asideFiles, h.attachmentsDir);
                }
                throw err;
              }
            });
          } catch (err) {
            // The restored database wouldn't open: the old one goes back, untouched, rather than
            // being deleted (Codex review #1). The before-restore archive has a copy as well.
            if (!(err instanceof ReopenFailed) || !existsSync(asideDb)) throw err;
            h.log.error('The restored database would not open; putting the previous one back', err.cause);
            await h.reopen(putBack);
            throw new ArchiveError('server.archives.putBack');
          }
          await rm(asideDb, { force: true });
          await rm(asideFiles, { recursive: true, force: true });
          return manifest;
        } finally {
          await rm(work, { recursive: true, force: true });
        }
      }),

    reset: ({ keepBackups }) =>
      exclusive(async () => {
        const archiveFolder = folder();
        let archive: string | null = null;
        if (keepBackups) {
          archive = (
            await createArchive(db(), {
              attachmentsDir: h.attachmentsDir,
              folder: archiveFolder,
              label: 'before-reset',
              version: h.version,
            })
          ).name;
        }
        const ours = keepBackups
          ? []
          : (await listArchives(archiveFolder)).map((a) => archivePath(archiveFolder, a.name));
        h.log.info(
          keepBackups
            ? `Resetting RailTally; everything was archived first as ${archive}`
            : 'Resetting RailTally, backups included',
        );
        await h.reopen(async () => {
          for (const suffix of ['', '-wal', '-shm']) await rm(`${h.dbPath}${suffix}`, { force: true });
          await rm(h.attachmentsDir, { recursive: true, force: true });
          await mkdir(h.attachmentsDir, { recursive: true });
          // Roster zips waiting for an export (routes/jmri.ts) hold CVs: they go too.
          await rm(path.join(h.dataDir, 'tmp', 'jmri-export'), { recursive: true, force: true });
          // So do give-away files kept for a retry (routes/transfer.ts).
          await rm(path.join(h.dataDir, 'tmp', 'give-away'), { recursive: true, force: true });
          if (!keepBackups) {
            for (const file of ours) await rm(file, { force: true });
            await rm(h.backupDir, { recursive: true, force: true });
          }
        });
        h.afterReset();
        return { archive };
      }),

    tick: async (now = Date.now()) => {
      if (busy || !h.getDb()) return null;
      const schedule = getInstallSetting(db(), 'archive.schedule');
      const due = nextArchiveDue(schedule, getInstallSetting(db(), 'archive.last_run'), now);
      if (due === null || due > now) return null;
      try {
        const info = await service.create('scheduled');
        setInstallSetting(db(), 'archive.last_run', now);
        const removed = await pruneArchives(folder(), 'scheduled', schedule.keep);
        h.log.info(
          `Scheduled archive written: ${info.name}${removed.length ? ` (removed ${removed.length} old)` : ''}`,
        );
        return info;
      } catch (err) {
        h.log.error('Scheduled archive failed', err);
        // Count it as a run so a broken folder doesn't retry every few minutes; the log says why,
        // and the next attempt is at the next scheduled time.
        setInstallSetting(db(), 'archive.last_run', now);
        return null;
      }
    },
  };
  return service;
}
