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
// Steps 4–5 leave a marker file (restore-in-progress.json) in the data folder until they're done.
// If the server stops in the middle (power cut, crash), the next start reads it: a swap cut
// short is undone (the old database and files go back), and a finished swap whose database
// won't open is undone too; otherwise the restore is finished (recoverInterruptedRestore).
//
// Reset (decided 2026-11-26, Settings → Danger zone): deletes the database and every photo
// and file, then starts empty at first-run setup. "Keep backups" first writes a
// "before-reset" archive and leaves the archives and pre-migration backups alone, so the
// reset can be undone from Settings → Backups; otherwise those are deleted too (only
// RailTally's own archive files, in case the archive folder is shared).

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, open, readdir, readFile, realpath, rename, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import {
  type Actor,
  type ArchiveScheduleValue,
  CoreError,
  describeMissingFiles,
  fileInUse,
  forgetMissingFile,
  getInstallSetting,
  type MissingFile,
  msg,
  nextArchiveDue,
  recordFileRestored,
  replaceMissingFile,
  setInstallSetting,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import {
  ArchiveError,
  type ArchiveInfo,
  archivePath,
  createArchive,
  extractArchive,
  listArchives,
  type Manifest,
  missingOriginals,
  pruneArchives,
} from './archive.ts';
import { type AccessSnapshot, applyAccess, readAccess } from './auth/restore-check.ts';
import { processUpload } from './files/images.ts';
import { FileStore } from './files/store.ts';
import type { Logger } from './logger.ts';
import { findMissingFiles, isMissing, isMissingNow, recoverFromArchive } from './missing-files.ts';

/**
 * Putting the old database and files back failed partway: the two may not match, so the server
 * must not open either until the next start finishes the put-back (Codex review of 7fa26bd).
 */
export class PutBackFailed extends Error {
  constructor(cause: unknown) {
    super('Putting the previous data back failed.', { cause });
  }
}

/** A path with links resolved as far as it exists (the rest is appended as written). */
async function resolved(p: string): Promise<string> {
  const abs = path.resolve(p);
  let head = abs;
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(await realpath(head), ...tail.reverse());
    } catch {
      const up = path.dirname(head);
      if (up === head) return abs;
      tail.push(path.basename(head));
      head = up;
    }
  }
}

/**
 * Whether a backup folder lies in (or is) the attachments folder, which a restore moves aside
 * and deletes and a reset deletes: archives kept there would go with it, the safety copy
 * included (Codex adversarial review 2026-12-09, batch 3). Links are followed.
 */
/** A pre-migration backup as backupDatabase names it (count, then ISO time): a copy named by hand doesn't match. */
const PRE_MIGRATION_BACKUP = /^pre-migration-\d{4}-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.sqlite$/;

/**
 * Files the old data left for later: roster zips waiting for an export hold CVs
 * (routes/jmri.ts), give-away files kept for a retry hold what was paid (routes/transfer.ts).
 * They go with a reset and a restore (pre-beta review 7h).
 */
async function clearScratch(dataDir: string): Promise<void> {
  await rm(path.join(dataDir, 'tmp', 'jmri-export'), { recursive: true, force: true });
  await rm(path.join(dataDir, 'tmp', 'give-away'), { recursive: true, force: true });
}

export async function insideAttachments(folder: string, attachmentsDir: string): Promise<boolean> {
  const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const f = norm(await resolved(folder));
  const a = norm(await resolved(attachmentsDir));
  return f === a || f.startsWith(a.endsWith(path.sep) ? a : a + path.sep);
}

/** Archives, an interrupted archive's zip, and its database snapshot, by the names createArchive gives them. */
const DEMO_ARCHIVE_LEFTOVERS =
  /^railtally-[a-z-]+-\d{8}-\d{6}(?:-\d{1,4})?\.zip$|^railtally-[a-z-]+-\d{8}-\d{6}(?:-[0-9a-f]{8})?\.zip\.part$|^\.snapshot-\d+-\d+\.sqlite(?:\.deflated)?$/;

/** Thrown by `reopen` when the database it swapped in won't open. */
export class ReopenFailed extends Error {
  constructor(cause: unknown) {
    super('The database could not be opened.', { cause });
  }
}

/** What a restore is in the middle of, kept on disk so a restart can finish or undo it. */
interface RestoreMarker {
  /**
   * `swapping`: files are being moved; `swapped`: the restored ones are all in place;
   * `putting-back`: the old ones are going back (written first, so a stop midway resumes it).
   */
  phase: 'swapping' | 'swapped' | 'putting-back';
  asideDb: string;
  asideFiles: string;
  /** Whether there was an attachments folder to set aside. */
  hadFiles: boolean;
  work: string;
}

const markerPath = (dataDir: string) => path.join(dataDir, 'restore-in-progress.json');

/**
 * Flushes a folder's entries (renames, new files) to disk, so after a power cut the marker and
 * the moves it describes come back in the order they were made. Windows can't open a folder for
 * this; NTFS keeps its metadata in a journal there.
 */
async function syncDir(dir: string): Promise<void> {
  if (process.platform === 'win32') return;
  const fh = await open(dir, 'r');
  try {
    await fh.sync();
  } finally {
    await fh.close();
  }
}

/**
 * Flushes every file under a folder, and the folders, to disk: the unpacked archive must be
 * there in full before the marker says "swapped" and the old copies go (plain Codex review of
 * c268889).
 */
async function syncTree(dir: string): Promise<void> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await syncTree(full);
    else if (e.isFile()) {
      const fh = await open(full, 'r+');
      try {
        await fh.sync();
      } finally {
        await fh.close();
      }
    }
  }
  await syncDir(dir);
}

async function writeMarker(
  dataDir: string,
  marker: RestoreMarker | ResetMarker,
  file = markerPath(dataDir),
): Promise<void> {
  // What came before (moves) is on disk first, then the marker itself, then its name.
  await syncDir(dataDir);
  const fh = await open(`${file}.part`, 'w');
  try {
    await fh.writeFile(JSON.stringify(marker));
    await fh.sync();
  } finally {
    await fh.close();
  }
  await rename(`${file}.part`, file);
  await syncDir(dataDir);
}

async function clearMarker(dataDir: string, file = markerPath(dataDir)): Promise<void> {
  await syncDir(dataDir); // the state it leaves behind is on disk before the marker goes
  await rm(file, { force: true });
}

// --- A reset the server stopped in the middle of (plain Codex review of 025c783) ---------

const resetMarkerPath = (dataDir: string) => path.join(dataDir, 'reset-in-progress.json');

interface ResetMarker {
  /** "moving": the database and files may be partway aside; "committed": only deleting is left. */
  phase: 'moving' | 'committed';
  asideDb: string;
  asideFiles: string;
  /** Archives and pre-migration backups to delete (a reset that doesn't keep backups). */
  remove: string[];
}

/** Deletes what a reset left behind; anything that can't go is named in the log. */
async function deleteResetLeftovers(log: Logger, m: ResetMarker): Promise<void> {
  const leftovers: [string, boolean][] = [
    ...['', '-wal', '-shm'].map((s): [string, boolean] => [`${m.asideDb}${s}`, false]),
    [m.asideFiles, true],
    // Files only: a folder that happens to match an archive's name is never emptied.
    ...m.remove.map((f): [string, boolean] => [f, false]),
  ];
  for (const [file, isFolder] of leftovers) {
    await rm(file, { recursive: isFolder, force: true }).catch((e) =>
      log.error(`Reset: couldn't delete ${file}; delete it by hand`, e),
    );
  }
}

/**
 * Finishes a reset the server stopped in the middle of, before the database is opened. Once
 * the database was moved aside the reset goes ahead (that's what was asked for, and opening
 * would make an empty database beside the old files); before that, the files go back.
 */
export async function finishInterruptedReset(h: {
  dataDir: string;
  dbPath: string;
  attachmentsDir: string;
  log: Logger;
}): Promise<void> {
  let m: ResetMarker;
  try {
    m = JSON.parse(await readFile(resetMarkerPath(h.dataDir), 'utf8')) as ResetMarker;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new Error(`${resetMarkerPath(h.dataDir)} is damaged; check the data folder before starting RailTally.`);
  }
  if (!['moving', 'committed'].includes(m.phase) || !m.asideDb || !m.asideFiles || !Array.isArray(m.remove)) {
    throw new Error(`${resetMarkerPath(h.dataDir)} is damaged; check the data folder before starting RailTally.`);
  }
  if (m.phase === 'committed' || (existsSync(m.asideDb) && !existsSync(h.dbPath))) {
    h.log.error('A reset was interrupted after the database was moved aside; finishing it.');
    if (m.phase === 'moving') {
      for (const s of ['-wal', '-shm']) await rm(`${h.dbPath}${s}`, { force: true });
      if (existsSync(h.attachmentsDir) && !existsSync(m.asideFiles)) await rename(h.attachmentsDir, m.asideFiles);
      await mkdir(h.attachmentsDir, { recursive: true });
      // Recorded before deleting, as the reset itself does: a second stop finishes it too
      // (plain Codex review of 22fe491).
      await writeMarker(h.dataDir, { ...m, phase: 'committed' }, resetMarkerPath(h.dataDir));
    } else {
      await mkdir(h.attachmentsDir, { recursive: true });
    }
    await deleteResetLeftovers(h.log, m);
  } else {
    h.log.error('A reset was interrupted before anything was deleted; putting the files back.');
    if (existsSync(m.asideFiles)) {
      await rmdir(h.attachmentsDir).catch(() => undefined); // only if empty (the reset made it)
      // Never open the database without its files: the marker stays and startup stops until the
      // folder can go back (plain Codex review of 3b9d9e3).
      if (existsSync(h.attachmentsDir)) {
        throw new Error(
          `A reset was interrupted: put ${m.asideFiles} back as ${h.attachmentsDir} before starting RailTally.`,
        );
      }
      await rename(m.asideFiles, h.attachmentsDir);
    }
  }
  await clearMarker(h.dataDir, resetMarkerPath(h.dataDir));
}

/**
 * Puts the database and files set aside by a restore back in place. Records that first, so a
 * stop halfway is resumed at the next start rather than taken for a finished restore (plain
 * Codex review of 7b91991). Safe to run again: whatever is already back is left alone.
 */
async function putBackAside(
  paths: { dataDir: string; dbPath: string; attachmentsDir: string },
  marker: RestoreMarker,
  /** The phase the marker on disk says now. */
  onDisk: RestoreMarker['phase'],
): Promise<void> {
  try {
    await writeMarker(paths.dataDir, { ...marker, phase: 'putting-back' });
  } catch (err) {
    // Can't be recorded (a full disk). If the marker already says the swap was under way, the
    // next start puts back anyway, so go ahead (Antigravity review of 7fa26bd). If it says
    // "swapped", a put-back stopped halfway would be taken for a finished restore: touch
    // nothing and fail (plain Codex review of c268889).
    if (onDisk === 'swapped') throw err;
  }
  if (existsSync(marker.asideDb)) {
    for (const suffix of ['', '-wal', '-shm']) await rm(`${paths.dbPath}${suffix}`, { force: true });
    await rename(marker.asideDb, paths.dbPath);
  }
  if (existsSync(marker.asideFiles)) {
    await rm(paths.attachmentsDir, { recursive: true, force: true });
    await rename(marker.asideFiles, paths.attachmentsDir);
  } else if (!marker.hadFiles) {
    // There were none: whatever is there now came from the archive.
    await rm(paths.attachmentsDir, { recursive: true, force: true });
    await mkdir(paths.attachmentsDir, { recursive: true });
  }
  // hadFiles but nothing aside: the files were never moved.
}

/**
 * At startup, before the database opens: finishes or undoes a restore the server stopped in
 * the middle of (Codex review of the restore change, parked until 2026-12-08). A swap cut short
 * is undone here. A finished swap is kept for now: the caller opens the database, then calls
 * `done()` (it opened) or `undo()` (it wouldn't: the old database and files go back).
 */
export async function recoverInterruptedRestore(h: {
  dataDir: string;
  dbPath: string;
  attachmentsDir: string;
  log: Logger;
}): Promise<{ done(): Promise<void>; undo(): Promise<void> } | null> {
  let text: string;
  try {
    text = await readFile(markerPath(h.dataDir), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null; // no restore was running
    throw err;
  }
  // A marker that can't be read stops startup: guessing could open the wrong data.
  const marker = JSON.parse(text) as RestoreMarker;
  if (!['swapping', 'swapped', 'putting-back'].includes(marker.phase) || !marker.asideDb || !marker.work) {
    throw new Error(`${markerPath(h.dataDir)} is damaged; check the data folder before starting RailTally.`);
  }
  const tidy = async () => {
    await rm(marker.work, { recursive: true, force: true });
    await clearMarker(h.dataDir);
  };
  // "Swapped" but no database where it should be (a move lost in a power cut): opening would make
  // an empty one and the old copy would then be deleted; put the old one back instead
  // (Antigravity review of 7fa26bd).
  if (marker.phase !== 'swapped' || !existsSync(h.dbPath)) {
    h.log.error('A restore was interrupted while moving files; putting the previous database and files back.');
    await putBackAside(h, marker, marker.phase);
    await tidy();
    return null;
  }
  h.log.info('A restore was interrupted after its files were in place; checking the restored database opens.');
  return {
    done: async () => {
      await syncDir(h.dataDir); // the restored state is on disk before the old copies go
      await rm(marker.asideDb, { force: true });
      await rm(marker.asideFiles, { recursive: true, force: true });
      // As a restore that wasn't interrupted (Antigravity review of item 7); a locked file there
      // is logged, never a reason not to start (plain Codex review of 025c783).
      await clearScratch(h.dataDir).catch((err) =>
        h.log.error("Couldn't clear files the previous data left in tmp", err),
      );
      await tidy();
    },
    undo: async () => {
      h.log.error('The restored database would not open; putting the previous one back.');
      await putBackAside(h, marker, 'swapped');
      await tidy();
    },
  };
}

export interface ArchiveService {
  folder(): string;
  /** Where photos and files are kept (a backup folder may not be inside it). */
  attachmentsDir: string;
  list(): Promise<ArchiveInfo[]>;
  /** `withoutMissing`: write it even if some files are missing (they're listed in its manifest). */
  create(label?: string, opts?: { withoutMissing?: boolean }): Promise<ArchiveInfo>;
  /** Files the database lists that aren't in the attachments folder, with what uses them. */
  missing(): Promise<MissingFile[]>;
  /**
   * Looks for missing files in an archive (an uploaded zip), or in every stored archive, newest
   * first, and puts back those whose bytes check out.
   */
  recover(zipPath: string | undefined, actor: Actor): Promise<{ recovered: number; stillMissing: number }>;
  /** Removes the records of missing files (refused for one whose file is there after all). */
  forget(attachmentIds: string[], actor: Actor): Promise<number>;
  /** Puts an uploaded file in place of a missing one. */
  replace(attachmentId: string, bytes: Uint8Array, actor: Actor): Promise<{ exact: boolean }>;
  /** Logs how many files are missing (at start). */
  checkAtStart(): Promise<void>;
  /** Full path of a stored archive (for download). */
  pathOf(name: string): string;
  /** `check` runs on an up-to-date copy of the archive's database before anything is swapped. */
  restore(zipPath: string, opts?: { check?: (db: Db) => void }): Promise<Manifest>;
  /** Deletes everything and starts at first-run setup. */
  reset(options: { keepBackups: boolean }): Promise<{ archive: string | null; missingFiles?: number }>;
  schedule(): ArchiveScheduleValue;
  setSchedule(value: unknown): ArchiveScheduleValue;
  nextRun(): number | null;
  /** The last scheduled archive that failed, until the next one succeeds. */
  lastFailure(): { at: number; message: string } | null;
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
   * meanwhile. `beforeClose` runs on the old database right before it closes, with no request
   * in between. Throws ReopenFailed when the database won't open (health is then "failed").
   */
  reopen(swap: () => Promise<void>, beforeClose?: (db: Db) => void): Promise<void>;
  /** After a reset: open the first-run setup window again. */
  afterReset(): void;
  /**
   * Before any archive is written: makes sure no JMRI roster file with CVs is stored (rule 9),
   * trying the clean-up again if it failed before. Throws an ArchiveError if it still can't.
   */
  beforeArchive?(): Promise<void>;
  /**
   * A demo install: no archive may be written (manual, before a reset or restore), and copies
   * left from before are deleted at start, since visitors are promised their sandbox is deleted
   * (pre-beta review, 2026-12-10).
   */
  demo?: boolean;
  /** A demo's configured RAILTALLY_BACKUP_DIR, swept at start too (inside its data folder only). */
  oldBackupDir?: string;
}

export function createArchiveService(h: ArchiveHooks): ArchiveService {
  let busy = false;
  /**
   * The last scheduled attempt, also kept here: saving it can fail too when the archive failed
   * because the disk is full (Codex reviews of W5). Tied to the database it belongs to, so a
   * restore or reset (a new database) reads its own stored values again.
   */
  let attempt: { db: Db; at: number; failure: { at: number; message: string } | null } | null = null;
  const current = () => (attempt && attempt.db === h.getDb() ? attempt : null);
  const lastRun = () => Math.max(getInstallSetting(db(), 'archive.last_run'), current()?.at ?? 0);
  const store = new FileStore(h.attachmentsDir);
  const db = () => {
    const d = h.getDb();
    if (!d) throw new ArchiveError('server.archives.stillStarting');
    return d;
  };
  const folder = () => {
    const configured = h.getDb() ? getInstallSetting(db(), 'archive.schedule').folder : null;
    return configured ? path.resolve(configured) : path.join(h.dataDir, 'archives');
  };
  /** The backup folder, refused if a restore or reset would delete it; CVs gone first. */
  const archiveFolder = async () => {
    if (h.demo) throw new ArchiveError('server.archives.demo');
    const f = folder();
    if (await insideAttachments(f, h.attachmentsDir)) throw new ArchiveError('server.archives.folderInsideAttachments');
    await h.beforeArchive?.();
    return f;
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

  /**
   * A demo's archives and pre-migration copies, left from before it stopped making them, with
   * what an archive cut short left behind. Only in the demo's own data folder: a folder set
   * elsewhere (an archive folder, RAILTALLY_BACKUP_DIR) may be shared with another install, whose
   * copies must never go, so those are named in the log for the operator to clear (Codex
   * adversarial review of c99b66d).
   */
  const forgetDemoCopies = async () => {
    const sweep = async (dir: string, ours: RegExp) => {
      // The data folder itself or inside it, links followed: a linked folder that is really
      // shared stays out (Codex review of 7b682e5).
      if (!(await insideAttachments(dir, h.dataDir))) {
        const left = (await readdir(dir).catch(() => [] as string[])).filter((n) => ours.test(n));
        if (left.length) {
          h.log.info(
            `Demo: ${left.length} old copies in ${dir}, outside the data folder, were left; delete them by hand`,
          );
        }
        return 0;
      }
      let removed = 0;
      for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        // Files only: a folder with a matching name is left, and doesn't stop the rest
        // (Antigravity review of c99b66d..8bd4cf3).
        if (!entry.isFile() || !ours.test(entry.name)) continue;
        await rm(path.join(dir, entry.name), { force: true });
        removed += 1;
      }
      return removed;
    };
    let removed = 0;
    try {
      // Finished archives, an archive's unfinished zip, and its database snapshot.
      // The finished names exactly as archives are named, so a railtally-export.zip saved there stays.
      // The default folder and the one set now: archives may sit in the other from before.
      const folders = new Set([path.join(h.dataDir, 'archives'), folder()]);
      for (const f of folders) removed += await sweep(f, DEMO_ARCHIVE_LEFTOVERS);
      // As backupDatabase names them (count, then ISO time), so a copy named by hand stays (Codex
      // review of 633b60d).
      // Also the backup folder set before demos kept their own (Codex review of 761cf9b).
      for (const dir of new Set([h.backupDir, h.oldBackupDir ?? h.backupDir])) {
        removed += await sweep(dir, PRE_MIGRATION_BACKUP);
      }
    } catch (err) {
      h.log.error("Demo: couldn't delete old copies of the database", err);
    }
    if (removed) h.log.info(`Demo: deleted ${removed} old archives and database copies (sandboxes are temporary)`);
  };

  const service: ArchiveService = {
    folder,
    attachmentsDir: h.attachmentsDir,
    list: () => listArchives(folder()),
    create: (label = 'manual', opts = {}) =>
      exclusive(async () => {
        const info = await createArchive(db(), {
          attachmentsDir: h.attachmentsDir,
          folder: await archiveFolder(),
          label,
          version: h.version,
          // A scheduled archive goes ahead without missing files: a backup lacking a few
          // photos beats none, and the Backups page warns until they're dealt with.
          allowMissing: label === 'scheduled' || opts.withoutMissing === true,
        });
        if (info.missingFiles) {
          h.log.info(`${info.name} was written without ${info.missingFiles} missing files (listed in its manifest)`);
        }
        return info;
      }),

    missing: async () => describeMissingFiles(db(), await findMissingFiles(db(), store)),

    recover: (zipPath, actor) =>
      exclusive(async () => {
        const wanted = new Set(await findMissingFiles(db(), store));
        const sources = zipPath ? [zipPath] : (await listArchives(folder())).map((a) => archivePath(folder(), a.name));
        let recovered = 0;
        /**
         * Each record of a file put back says so in its collection's history, written the moment
         * the file is in place (so stopping midway can't lose it), against the records there at
         * that moment (one indexed lookup per file). A failure only loses its own history line.
         */
        const record = (sha: string) => {
          let rows: MissingFile[];
          try {
            rows = describeMissingFiles(db(), [sha]);
          } catch (err) {
            h.log.error(`Couldn't look up the records of a file put back (${sha})`, err);
            return;
          }
          for (const r of rows) {
            try {
              recordFileRestored(db(), { collectionId: r.collectionId, actor }, r.attachmentId, 'archive');
            } catch (err) {
              h.log.error(`Couldn't record that ${r.attachmentId} was put back`, err);
            }
          }
        };
        for (const source of sources) {
          if (wanted.size === 0) break;
          try {
            const result = await recoverFromArchive(source, wanted, store, (sha) => {
              wanted.delete(sha);
              recovered++;
              record(sha);
            });
            // A file with no zip entries at all isn't an archive.
            if (result.entries === 0) throw new Error('not a zip');
          } catch (err) {
            // A stored archive that can't be read is skipped; an uploaded one is refused, unless
            // some files already came back from it (those are recorded; the rest stay listed).
            if (zipPath && recovered === 0) throw new ArchiveError('server.archives.unreadable');
            h.log.error(`Couldn't look for missing files in ${path.basename(source)}`, err);
          }
        }
        if (recovered) h.log.info(`Put back ${recovered} missing files from archives; ${wanted.size} still missing`);
        return { recovered, stillMissing: wanted.size };
      }),

    forget: (attachmentIds, actor) =>
      exclusive(async () => {
        const ids = [...new Set(attachmentIds)];
        const missing = new Set(await findMissingFiles(db(), store));
        const rows = describeMissingFiles(db(), [...missing]);
        const byId = new Map(rows.map((r) => [r.attachmentId, r]));
        // Every id must be a missing file: a file that's there is never forgotten this way. Each
        // is checked again just before the change, in case it came back meanwhile.
        for (const id of ids) {
          const row = byId.get(id);
          if (!row || !(await isMissing(store.filePath(row.sha256)))) {
            throw new CoreError('validation_failed', msg('files.notMissing'));
          }
        }
        // All or nothing: one transaction for the whole list.
        // The last check is made without pausing, inside the transaction: nothing (an upload
        // putting a file back) can run between it and the change.
        db().transaction((tx) => {
          for (const id of ids) {
            const row = byId.get(id) as MissingFile;
            if (!isMissingNow(store.filePath(row.sha256))) {
              throw new CoreError('validation_failed', msg('files.notMissing'));
            }
            forgetMissingFile(tx as unknown as Db, { collectionId: row.collectionId, actor }, id);
          }
        });
        h.log.info(`Forgot ${ids.length} missing files`);
        return ids.length;
      }),

    replace: (attachmentId, bytes, actor) =>
      exclusive(async () => {
        const missing = await findMissingFiles(db(), store);
        const row = describeMissingFiles(db(), missing).find((r) => r.attachmentId === attachmentId);
        if (!row) throw new CoreError('validation_failed', msg('files.notMissing'));
        const ctx = { collectionId: row.collectionId, actor };
        const raw = createHash('sha256').update(bytes).digest('hex');
        const processed = await processUpload(bytes);
        // The very file that went missing (a PDF, or a photo downloaded from RailTally before):
        // it goes back as it was, and nothing else changes.
        if (raw === row.sha256 || processed.sha256 === row.sha256) {
          // Its records already exist, so it needs no hold beyond the write.
          (await store.put(row.sha256, raw === row.sha256 ? bytes : processed.bytes, processed.thumbnail ?? null))();
          // Every record of that file (one per collection that has it) says it came back.
          for (const r of describeMissingFiles(db(), [row.sha256])) {
            recordFileRestored(db(), { collectionId: r.collectionId, actor }, r.attachmentId, 'upload');
          }
          return { exact: true };
        }
        const release = await store.put(processed.sha256, processed.bytes, processed.thumbnail);
        try {
          // Checked again just before the change: if the original came back meanwhile (an
          // ordinary upload of the same file), its links stay with it.
          if (!isMissingNow(store.filePath(row.sha256))) {
            throw new CoreError('validation_failed', msg('files.notMissing'));
          }
          replaceMissingFile(db(), ctx, attachmentId, {
            sha256: processed.sha256,
            sizeBytes: processed.bytes.length,
            mimeType: processed.mimeType,
            widthPx: processed.widthPx,
            heightPx: processed.heightPx,
            hasThumbnail: processed.thumbnail !== null,
            metadataStripped: processed.metadataStripped,
          });
        } finally {
          release();
        }
        return { exact: false };
      }),

    checkAtStart: async () => {
      if (h.demo) await forgetDemoCopies();
      // Files nothing uses any more (a deletion a restart interrupted, or one that waited on an
      // upload) go now, checked one by one under each file's lock.
      // Under the archive lock, never alongside a restore, so a deletion checked against one
      // database never lands in another's attachments folder. If an archive or restore holds
      // the lock, try again every few seconds until it's free.
      for (;;) {
        try {
          const removed = await exclusive(() => store.removeOrphans((sha) => fileInUse(db(), sha)));
          if (removed) h.log.info(`Removed ${removed} stored files nothing uses any more`);
          break;
        } catch (err) {
          if (err instanceof ArchiveError && err.key === 'server.archives.busy') {
            await new Promise((r) => setTimeout(r, 5000).unref());
            continue;
          }
          h.log.error("Couldn't clear unused files from the attachments folder", err);
          break;
        }
      }
      try {
        const missing = await findMissingFiles(db(), store);
        if (missing.length) {
          h.log.info(
            `${missing.length} files the database lists are missing from the attachments folder; see Settings → Backups`,
          );
        }
      } catch (err) {
        h.log.error("Couldn't check the attachments folder for missing files", err);
      }
    },
    pathOf: (name) => archivePath(folder(), name),
    schedule: () => getInstallSetting(db(), 'archive.schedule'),
    setSchedule: (value) => setInstallSetting(db(), 'archive.schedule', value),
    nextRun: () => nextArchiveDue(getInstallSetting(db(), 'archive.schedule'), lastRun()),
    lastFailure: () => {
      const known = current();
      return known ? known.failure : getInstallSetting(db(), 'archive.last_failure');
    },

    restore: (zipPath, opts = {}) =>
      exclusive(async () => {
        const work = path.join(h.dataDir, `restore-${Date.now()}`);
        try {
          // The sign-in setup the lockout check sees, read in the same synchronous step as the
          // check: if it differs at the swap, the restore is refused rather than keeping settings
          // nobody checked (Codex reviews of 761cf9b and 562725a).
          let checkedSignIn: string | null = null;
          const manifest = await extractArchive(zipPath, work, {
            check: (trial) => {
              checkedSignIn = JSON.stringify(readAccess(db()).settings);
              opts.check?.(trial);
            },
          });
          const before = await createArchive(db(), {
            attachmentsDir: h.attachmentsDir,
            folder: await archiveFolder(),
            label: 'before-restore',
            version: h.version,
            allowMissing: true,
          });
          h.log.info(`Restoring archive from ${manifest.version}; current state saved as ${before.name}`);
          if (before.missingFiles) {
            h.log.info(
              `${before.missingFiles} files the database lists were already missing; ${before.name} lacks them`,
            );
          }
          const absent = await missingOriginals(work);
          if (absent > 0) h.log.info(`The archive being restored lacks ${absent} files its database lists`);
          await syncTree(work);
          // This install's sign-in settings and ways in as they are at the moment it closes: no
          // sign-in, token or invite link it has taken away comes back (pre-beta review).
          let access: AccessSnapshot | Error | null = null;
          const asideDb = `${h.dbPath}.before-restore-${Date.now()}`;
          const asideFiles = `${h.attachmentsDir}.before-restore-${Date.now()}`;
          const marker: RestoreMarker = {
            phase: 'swapping',
            asideDb,
            asideFiles,
            hadFiles: existsSync(h.attachmentsDir),
            work,
          };
          // The swap's own failure leaves the marker at "swapping"; after it, at "swapped".
          let onDisk: RestoreMarker['phase'] = 'swapping';
          const putBack = async () => {
            try {
              await putBackAside(h, marker, onDisk);
            } catch (err) {
              throw new PutBackFailed(err);
            }
          };
          try {
            await h.reopen(
              async () => {
                await writeMarker(h.dataDir, marker);
                try {
                  // Hooks that never call beforeClose (tests) still have the database open.
                  const now = access ?? readAccess(db());
                  // A read that failed is reported here, where nothing has moved yet.
                  if (now instanceof Error) throw now;
                  if (JSON.stringify(now.settings) !== checkedSignIn)
                    throw new ArchiveError('server.archives.signInChanged');
                  applyAccess(path.join(work, 'railtally.sqlite'), now);
                  await rename(h.dbPath, asideDb);
                  for (const suffix of ['-wal', '-shm']) await rm(`${h.dbPath}${suffix}`, { force: true });
                  if (existsSync(h.attachmentsDir)) await rename(h.attachmentsDir, asideFiles);
                  await rename(path.join(work, 'railtally.sqlite'), h.dbPath);
                  const restored = path.join(work, 'attachments');
                  if (existsSync(restored)) await rename(restored, h.attachmentsDir);
                  else await mkdir(h.attachmentsDir, { recursive: true });
                  // Inside the protected step: if this can't be written, the swap is undone before
                  // the server serves the restored data (plain Codex review of 7b91991).
                  // Counted as written from the start: the rename can succeed and a later sync fail
                  // (plain Codex review of c382650), so any doubt takes the careful path.
                  onDisk = 'swapped';
                  await writeMarker(h.dataDir, { ...marker, phase: 'swapped' });
                } catch (err) {
                  // Put the old database and files back before reopening.
                  await putBack();
                  await clearMarker(h.dataDir);
                  throw err;
                }
              },
              (live) => {
                // Never throws: the old database must close normally either way (Codex review of 761cf9b).
                try {
                  access = readAccess(live);
                } catch (err) {
                  access = err instanceof Error ? err : new Error(String(err));
                }
              },
            );
          } catch (err) {
            // The restored database wouldn't open: the old one goes back, untouched, rather than
            // being deleted (Codex review #1). The before-restore archive has a copy as well.
            if (!(err instanceof ReopenFailed) || !existsSync(asideDb)) throw err;
            h.log.error('The restored database would not open; putting the previous one back', err.cause);
            await h.reopen(putBack);
            await clearMarker(h.dataDir);
            throw new ArchiveError('server.archives.putBack');
          }
          await syncDir(h.dataDir); // the restored state is on disk before the old copies go
          await rm(asideDb, { force: true });
          await rm(asideFiles, { recursive: true, force: true });
          await clearMarker(h.dataDir);
          // The restored data never sees what the replaced data left for later.
          await clearScratch(h.dataDir).catch((err) =>
            h.log.error("Couldn't clear files the previous data left in tmp", err),
          );
          return manifest;
        } finally {
          await rm(work, { recursive: true, force: true });
        }
      }),

    reset: ({ keepBackups }) =>
      exclusive(async () => {
        // Keeping backups: refused if the reset would delete them (and the safety copy with them).
        const backups = keepBackups ? await archiveFolder() : folder();
        let archive: string | null = null;
        let missingFiles = 0;
        if (keepBackups) {
          const info = await createArchive(db(), {
            attachmentsDir: h.attachmentsDir,
            folder: backups,
            label: 'before-reset',
            version: h.version,
            allowMissing: true,
          });
          archive = info.name;
          missingFiles = info.missingFiles ?? 0;
        }
        const ours = keepBackups ? [] : (await listArchives(backups)).map((a) => archivePath(backups, a.name));
        h.log.info(
          !keepBackups
            ? 'Resetting RailTally, backups included'
            : missingFiles
              ? `Resetting RailTally; archived first as ${archive}, without ${missingFiles} files the database lists that were already missing`
              : `Resetting RailTally; everything was archived first as ${archive}`,
        );
        await h.reopen(async () => {
          // First moved aside, which can be undone: a file Windows keeps locked refuses the move,
          // everything goes back, and the server opens the data as it was. Deleted only once both
          // moves worked; a marker lets the next start finish a reset cut off halfway (pre-beta
          // review 7h; Codex reviews of item 7).
          await clearScratch(h.dataDir);
          const stamp = Date.now();
          const remove: string[] = [...ours];
          if (!keepBackups) {
            // Only RailTally's own pre-migration backups: the folder may hold other things.
            for (const dir of new Set([h.backupDir, h.oldBackupDir ?? h.backupDir])) {
              for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
                if (entry.isFile() && PRE_MIGRATION_BACKUP.test(entry.name)) remove.push(path.join(dir, entry.name));
              }
            }
          }
          const marker: ResetMarker = {
            phase: 'moving',
            asideDb: `${h.dbPath}.before-reset-${stamp}`,
            asideFiles: `${h.attachmentsDir}.before-reset-${stamp}`,
            remove,
          };
          await writeMarker(h.dataDir, marker, resetMarkerPath(h.dataDir));
          const moved: [string, string][] = [];
          const move = async (from: string, to: string) => {
            if (!existsSync(from)) return;
            await rename(from, to);
            moved.push([from, to]);
          };
          try {
            for (const suffix of ['', '-wal', '-shm']) await move(`${h.dbPath}${suffix}`, `${marker.asideDb}${suffix}`);
            await move(h.attachmentsDir, marker.asideFiles);
            await mkdir(h.attachmentsDir, { recursive: true });
          } catch (err) {
            for (const [from, to] of moved.reverse()) {
              await rename(to, from).catch((e) => h.log.error(`Reset: couldn't move ${to} back to ${from}`, e));
            }
            // Left in place when something couldn't go back: the next start sorts it out.
            if (moved.every(([from]) => existsSync(from))) await clearMarker(h.dataDir, resetMarkerPath(h.dataDir));
            throw err;
          }
          // The reset has happened: recorded before anything is deleted, so a stop during the
          // deleting is finished at the next start, never undone. What's left is deleted; anything
          // that can't be is named in the log to delete by hand (old data, never left silently).
          await writeMarker(h.dataDir, { ...marker, phase: 'committed' }, resetMarkerPath(h.dataDir));
          await deleteResetLeftovers(h.log, marker);
          await clearMarker(h.dataDir, resetMarkerPath(h.dataDir));
        });
        h.afterReset();
        return { archive, ...(missingFiles ? { missingFiles } : {}) };
      }),

    tick: async (now = Date.now()) => {
      if (busy || !h.getDb()) return null;
      const schedule = getInstallSetting(db(), 'archive.schedule');
      const due = nextArchiveDue(schedule, lastRun(), now);
      if (due === null || due > now) return null;
      try {
        const info = await service.create('scheduled');
        attempt = { db: db(), at: now, failure: null };
        setInstallSetting(db(), 'archive.last_run', now);
        setInstallSetting(db(), 'archive.last_failure', null);
        // An archive missing some files never pushes out older ones: one of those may hold the
        // last copy of a missing file (Codex adversarial review of 0287f2e).
        // Clearing out old archives failing (one open in another program) isn't a failed backup:
        // the new archive is written. The log says so; the next run tries again.
        let removed: string[] = [];
        if (!info.missingFiles) {
          try {
            removed = await pruneArchives(folder(), 'scheduled', schedule.keep);
          } catch (err) {
            h.log.error("Couldn't remove older scheduled archives", err);
          }
        }
        if (info.missingFiles) h.log.info('Older scheduled archives kept while files are missing');
        h.log.info(
          `Scheduled archive written: ${info.name}${removed.length ? ` (removed ${removed.length} old)` : ''}`,
        );
        return info;
      } catch (err) {
        h.log.error('Scheduled archive failed', err);
        // Count it as a run so a broken folder doesn't retry every few minutes; the log and
        // Settings → Backups say why, and the next attempt is at the next scheduled time.
        const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
        const failure = { at: now, message };
        attempt = { db: db(), at: now, failure };
        try {
          setInstallSetting(db(), 'archive.last_run', now);
          setInstallSetting(db(), 'archive.last_failure', failure);
        } catch (saveErr) {
          // A full disk: the notice still shows from memory until the server restarts.
          h.log.error("Couldn't save the failed archive's status", saveErr);
        }
        return null;
      }
    },
  };
  return service;
}
