// Collection archives (roadmap 1.31): the whole install in one zip, for backups, moving to a
// new machine, or undoing a big mistake.
//
//   manifest.json        { app, version, createdAt, label }
//   railtally.sqlite     a consistent snapshot (VACUUM INTO, safe while running)
//   attachments/…        every stored photo/receipt and thumbnail, same layout as on disk
//
// Zips are written to a temporary name and renamed when complete, so a crash never leaves a
// file that looks like a finished archive. Extraction only accepts the paths above (no
// "../" tricks), and refuses archives made by a newer RailTally than this one.

import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { type FileHandle, link, mkdir, open, readdir, readFile, rename, rm, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { type MessageKey, type MessageParams, messageText } from '@railtally/core';
import { type Db, openDatabase, pendingMigrations, runMigrations } from '@railtally/db';
import { Unzip, UnzipInflate } from 'fflate';
import { z } from 'zod';
import { entriesEnd, ZipWriter } from './zip-writer.ts';

/**
 * Why checking an archive failed, as a message key: a full disk or a failed write is said as
 * such, so a good backup isn't taken for a damaged one (Codex review of 95fcfd6).
 */
export function checkFailure(err: unknown, otherwise: MessageKey): MessageKey {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code !== 'string') return otherwise;
  if (code === 'ENOSPC' || code === 'EDQUOT' || code === 'SQLITE_FULL' || code.startsWith('SQLITE_IOERR')) {
    return 'server.archives.noSpace';
  }
  return otherwise;
}

/** A refused archive action, with its words in core's message file (translated on screen). */
export class ArchiveError extends Error {
  readonly key: MessageKey;
  readonly params: MessageParams;
  constructor(key: MessageKey, params: MessageParams = {}) {
    super(messageText(key, params));
    this.key = key;
    this.params = params;
  }
}

export interface ArchiveInfo {
  name: string;
  sizeBytes: number;
  createdAt: number;
  /** Originals the database lists that weren't on disk (only with `allowMissing`). */
  missingFiles?: number;
}

export interface Manifest {
  app: 'RailTally';
  version: string;
  createdAt: number;
  label: string;
  /**
   * Originals the database lists that weren't on disk when the archive was written (a
   * scheduled archive, or the safety copy before a restore or reset, goes ahead without them).
   */
  missingFiles?: string[];
  /** How many were left out (missing or damaged); `missingFiles` lists the first 10,000. */
  missingCount?: number;
}

/**
 * An uploaded manifest is checked, not trusted (TS-4): `null` or `[]` is "not a RailTally
 * archive" rather than a crash. Only `app` decides; a field of the wrong type falls back to a
 * plain value, so an archive that restored before still restores and nothing odd reaches the UI.
 */
const ManifestFile = z.object({
  app: z.literal('RailTally'),
  version: z.string().max(100).catch(''),
  createdAt: z.number().catch(0),
  label: z.string().max(500).catch(''),
  missingFiles: z.array(z.string()).optional().catch(undefined),
  missingCount: z.number().int().nonnegative().optional().catch(undefined),
});

/** A manifest lists at most this many left-out files, so it stays well under the 1 MB a restore reads. */
export const MANIFEST_LISTS_AT_MOST = 10_000;

// A second archive in the same second gets "-2", "-3"... rather than replacing the first.
const NAME = /^railtally-([a-z-]+)-(\d{8}-\d{6})(?:-\d{1,4})?\.zip$/;
const ATTACHMENT_PATH = /^attachments\/(?:thumbs\/)?[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{64}(?:\.webp)?$/;
const ALREADY_COMPRESSED = /\.(webp)$|^attachments\/[0-9a-f]{2}\//; // photos are JPEG/PNG/WebP already

const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

async function* walk(dir: string, base = dir): AsyncGenerator<string> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(full, base);
    else if (e.isFile() && !e.name.includes('.tmp-')) yield path.relative(base, full).split(path.sep).join('/');
  }
}

/** Writes an archive of the open database and the attachments folder into `folder`. */
export async function createArchive(
  db: Db,
  opts: {
    attachmentsDir: string;
    folder: string;
    label: string;
    version: string;
    /**
     * Go ahead without missing originals, listing them in the manifest and saying how many:
     * the safety copy before a restore or reset (so a broken install can still be restored or
     * reset), a scheduled archive (a backup lacking a few photos beats none), or a manual one
     * the administrator chose to make anyway (2026-12-09, missing files).
     */
    allowMissing?: boolean;
    /** How many left-out files the manifest lists (default MANIFEST_LISTS_AT_MOST; lowered in tests). */
    listAtMost?: number;
    /** Tests only: write the ZIP64 forms even where the classic ones fit. */
    zip64Always?: boolean;
  },
): Promise<ArchiveInfo> {
  await mkdir(opts.folder, { recursive: true });
  const base = `railtally-${opts.label}-${stamp()}`;
  let name = `${base}.zip`;
  const temp = path.join(opts.folder, `${base}-${randomBytes(4).toString('hex')}.zip.part`);
  const snapshot = path.join(opts.folder, `.snapshot-${process.pid}-${Date.now()}.sqlite`);
  const missing: string[] = [];
  let out: import('node:fs').WriteStream | null = null;
  // Everything from the snapshot on sits in the try, so a failure (a full disk, say) never
  // leaves a snapshot behind in the archives folder (Codex review of d1ad021).
  try {
    db.$client.prepare('VACUUM INTO ?').run(snapshot);
    // Only files the snapshot refers to go in: a file left behind on disk (a cleanup cut short,
    // say) never reaches an archive (Codex review of 7025bb2). Read from the snapshot itself,
    // attached for a moment, so the list matches the database in the archive exactly.
    const wanted = new Set<string>();
    db.$client.prepare('ATTACH DATABASE ? AS archived').run(snapshot);
    try {
      const rows = db.$client.prepare('select distinct sha256 from archived.attachments').all() as { sha256: string }[];
      for (const r of rows) wanted.add(r.sha256);
    } finally {
      db.$client.prepare('DETACH DATABASE archived').run();
    }
    // Every original the snapshot lists goes in, read from where the store keeps it. One that
    // is missing stops the archive before it is started, so a backup never claims photos and
    // receipts it doesn't hold (adversarial review 2026-12-09 #10).
    const original = (sha: string) => `${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`;
    const originals: string[] = [];
    for (const sha of [...wanted].sort()) {
      try {
        if (!(await stat(path.join(opts.attachmentsDir, ...original(sha).split('/')))).isFile()) throw new Error();
        originals.push(sha);
      } catch {
        missing.push(sha);
      }
    }
    if (missing.length > 0 && !opts.allowMissing) {
      throw new ArchiveError('server.archives.filesMissing', {
        count: missing.length,
        first: (missing[0] ?? '').slice(0, 12),
      });
    }

    const stream = createWriteStream(temp);
    out = stream;
    // A write error is held from the start (an unhandled rejection would stop the server) and
    // fails the next write, so the archive stops there (Codex adversarial review of 1227c0f).
    let streamError: Error | null = null;
    const done = new Promise<void>((resolve, reject) => {
      stream.on('finish', resolve);
      stream.on('error', (err) => {
        streamError = err;
        reject(err);
      });
    });
    done.catch(() => undefined);
    // One file at a time, waiting for the disk to catch up: otherwise a slow disk lets the
    // whole archive pile up in memory (L2 review E4). ZIP64 where needed: past 65,535 files or
    // 4 GB a classic zip breaks (pre-beta review, 2026-12-10).
    // Waits for the disk to catch up; its listeners go when it settles, so nothing piles up
    // over many writes (Codex review of eea7abc).
    const drained = () =>
      new Promise<void>((resolve, reject) => {
        const off = () => {
          stream.off('drain', ok);
          stream.off('error', bad);
          stream.off('close', gone);
        };
        const ok = () => {
          off();
          resolve();
        };
        const bad = (err: Error) => {
          off();
          reject(err);
        };
        const gone = () => {
          off();
          reject(streamError ?? new Error('archive file closed'));
        };
        stream.on('drain', ok);
        stream.on('error', bad);
        stream.on('close', gone);
      });
    const zip = new ZipWriter(async (chunk) => {
      if (streamError || stream.destroyed) throw streamError ?? new Error('archive file closed');
      if (!stream.write(chunk)) await drained();
    }, opts.zip64Always);
    const add = (entry: string, bytes: Uint8Array, store: boolean) => zip.add(entry, bytes, !store);
    // Streamed: a database past 2 GB can't be read into memory at once (Codex adversarial review of 1227c0f).
    await zip.addFile('railtally.sqlite', snapshot, true);
    // A file that vanishes between the check and here fails the archive (the read throws).
    // Each one's bytes must match its name, as a restore will check, so no backup is written
    // that the restore would refuse (Codex adversarial review of 8689d25). A damaged file is
    // set aside (renamed, never deleted), so it shows as missing on Settings → Backups, where it
    // can be put back from an older archive, replaced or let go. It stops a manual archive and
    // is left out of the others like a missing one (listed, and older scheduled archives kept).
    for (const sha of originals) {
      const rel = original(sha);
      const file = path.join(opts.attachmentsDir, ...rel.split('/'));
      const bytes = await readFile(file);
      if (createHash('sha256').update(bytes).digest('hex') !== sha) {
        await rename(file, `${file}.damaged-${Date.now()}`);
        if (!opts.allowMissing) {
          throw new ArchiveError('server.archives.fileDamagedOnDisk', { first: sha.slice(0, 12) });
        }
        missing.push(sha);
        continue;
      }
      await add(`attachments/${rel}`, bytes, true);
    }
    // Thumbnails can be made again, so one missing is fine.
    for await (const rel of walk(path.join(opts.attachmentsDir, 'thumbs'))) {
      const entry = `attachments/thumbs/${rel}`;
      if (!ATTACHMENT_PATH.test(entry)) continue;
      const sha = /([0-9a-f]{64})\.webp$/.exec(entry)?.[1];
      if (!sha || !wanted.has(sha)) continue;
      const thumb = await readFile(path.join(opts.attachmentsDir, 'thumbs', rel)).catch(() => null);
      if (thumb) await add(entry, thumb, ALREADY_COMPRESSED.test(entry));
    }
    // Last, so it can list what was left out. The list is cut to fit the manifest limit a restore
    // allows; the count is always whole.
    const manifest: Manifest = {
      app: 'RailTally',
      version: opts.version,
      createdAt: Date.now(),
      label: opts.label,
      ...(missing.length
        ? { missingFiles: missing.slice(0, opts.listAtMost ?? MANIFEST_LISTS_AT_MOST), missingCount: missing.length }
        : {}),
    };
    await add('manifest.json', new TextEncoder().encode(JSON.stringify(manifest, null, 2)), false);
    await zip.finish();
    stream.end();
    await done;
    name = await publish(temp, opts.folder, base);
  } finally {
    // A failure partway (a damaged or vanished file) leaves the zip stream open: closed first,
    // so the file handle goes and the part file can be deleted (plain Codex review of 9d61f91).
    if (out && !out.closed) {
      const closed = once(out, 'close').catch(() => undefined);
      out.destroy();
      await closed;
    }
    await rm(snapshot, { force: true });
    await rm(temp, { force: true });
  }
  const info = await stat(path.join(opts.folder, name));
  return {
    name,
    sizeBytes: info.size,
    createdAt: info.mtimeMs,
    ...(missing.length ? { missingFiles: missing.length } : {}),
  };
}

/**
 * Gives a finished archive its name without ever replacing one already there: two archives in
 * the same second (two quick restores) get "-2", "-3"... (Codex adversarial review 2026-12-09,
 * batch 3). A hard link fails if the name is taken; where links aren't possible (some network
 * shares) the name is checked first, which is enough as archives are written one at a time.
 */
async function publish(temp: string, folder: string, base: string): Promise<string> {
  for (let n = 1; n < 1000; n++) {
    const name = n === 1 ? `${base}.zip` : `${base}-${n}.zip`;
    const final = path.join(folder, name);
    try {
      await link(temp, final);
      return name;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') continue;
      if (existsSync(final)) continue;
      await rename(temp, final);
      return name;
    }
  }
  throw new Error('No free archive name');
}

export async function listArchives(folder: string): Promise<ArchiveInfo[]> {
  let names: string[];
  try {
    names = await readdir(folder);
  } catch {
    return [];
  }
  const out: ArchiveInfo[] = [];
  for (const name of names.filter((n) => NAME.test(n))) {
    const s = await stat(path.join(folder, name));
    out.push({ name, sizeBytes: s.size, createdAt: s.mtimeMs });
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

/** The full path of an archive by name, refusing anything that isn't one of ours. */
export function archivePath(folder: string, name: string): string {
  if (!NAME.test(name)) throw new ArchiveError('server.archives.notArchiveName');
  return path.join(folder, name);
}

/** Deletes the oldest archives with this label beyond `keep`. Other labels are left alone. */
export async function pruneArchives(folder: string, label: string, keep: number): Promise<string[]> {
  const mine = (await listArchives(folder)).filter((a) => NAME.exec(a.name)?.[1] === label);
  const gone = mine.slice(keep);
  for (const a of gone) await rm(path.join(folder, a.name), { force: true });
  return gone.map((a) => a.name);
}

/** At most this many files in an archive, and this large a manifest. */
const MAX_ENTRIES = 1_000_000;
export const MAX_MANIFEST_BYTES = 1024 * 1024;
/** Reading the archive pauses while this much unpacked data waits to be written. */
const HIGH_WATER = 16 * 1024 * 1024;
/** Left free on the disk after unpacking (the database and the log still need room). */
const KEEP_FREE = 100 * 1024 * 1024;

async function freeSpace(dir: string): Promise<number> {
  try {
    const s = await statfs(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/**
 * Unpacks an archive into `dest` (which must not exist) and checks it: our manifest, a
 * RailTally database, not from a newer version, and every photo or file exactly the bytes its
 * name says. Returns the manifest.
 */
export async function extractArchive(
  zipPath: string,
  dest: string,
  opts: {
    freeBytes?: number;
    /** Run on an up-to-date copy of the archive's database; throws an ArchiveError to refuse. */
    check?: (db: Db) => void;
  } = {},
): Promise<Manifest> {
  await mkdir(dest, { recursive: false });
  // Each file goes straight to disk as it unpacks, and reading pauses while the disk catches up,
  // so memory stays small. The whole archive may unpack to at most 20 times its size plus
  // 100 MB (photos are stored as they are; the database shrinks a few times), and never to more
  // than the disk has free, so a damaged or hostile zip can't fill the memory or the disk
  // (L2 review E4; Codex adversarial review 2026-12-09, batch 3).
  const free = opts.freeBytes ?? (await freeSpace(path.dirname(dest)));
  const byRatio = (await stat(zipPath)).size * 20 + 100 * 1024 * 1024;
  const bySpace = Math.max(0, free - KEEP_FREE);
  const maxTotal = Math.min(byRatio, bySpace);
  let total = 0;
  let entries = 0;
  let queued = 0;
  let failure: ArchiveError | null = null;
  let wake: (() => void) | null = null;
  const resume = () => {
    const w = wake;
    wake = null;
    w?.();
  };
  const writes: Promise<void>[] = [];
  /** Stops the files still unpacking, closing what they opened. */
  const unfinished = new Set<() => void>();
  const fail = (err: ArchiveError) => {
    failure ??= err;
    for (const stop of [...unfinished]) stop();
    resume();
  };
  const unzip = new Unzip((file) => {
    if (failure) return;
    const entry = file.name;
    if (entry.endsWith('/')) return;
    if (entry !== 'manifest.json' && entry !== 'railtally.sqlite' && !ATTACHMENT_PATH.test(entry)) {
      fail(new ArchiveError('server.archives.unexpectedFile', { name: entry.slice(0, 80) }));
      return;
    }
    if (++entries > MAX_ENTRIES) {
      fail(new ArchiveError('server.archives.unpacksTooBig'));
      return;
    }
    const limit = entry === 'manifest.json' ? MAX_MANIFEST_BYTES : Number.POSITIVE_INFINITY;
    const target = path.join(dest, ...entry.split('/'));
    writes.push(
      new Promise<void>((resolve, reject) => {
        let fh: FileHandle | null = null;
        let writeError: unknown = null;
        let size = 0;
        let settled = false;
        // "wx": an archive naming the same file twice is refused, never one copy over another.
        let chain: Promise<void> = mkdir(path.dirname(target), { recursive: true })
          .then(async () => {
            fh = await open(target, 'wx');
          })
          .catch((err) => {
            writeError = err;
          });
        const settle = (err?: unknown) => {
          if (settled) return;
          settled = true;
          unfinished.delete(stop);
          void chain
            .then(async () => {
              await (fh as FileHandle | null)?.close().catch((e) => {
                writeError ??= e;
              });
            })
            .then(() => {
              const why = err ?? writeError;
              if (why) reject(why);
              else resolve();
            });
        };
        const stop = () => {
          file.terminate();
          settle(new Error('stopped'));
        };
        unfinished.add(stop);
        file.ondata = (err, data, last) => {
          if (settled) return;
          if (err) return fail(new ArchiveError('server.archives.unreadable'));
          size += data.length;
          total += data.length;
          if (size > limit) return fail(new ArchiveError('server.archives.unpacksTooBig'));
          if (total > maxTotal) {
            return fail(
              new ArchiveError(
                maxTotal === bySpace ? 'server.archives.notEnoughSpace' : 'server.archives.unpacksTooBig',
              ),
            );
          }
          queued += data.length;
          chain = chain.then(async () => {
            try {
              if (!writeError) await (fh as FileHandle | null)?.write(data);
            } catch (e) {
              writeError = e;
              fail(new ArchiveError(checkFailure(e, 'server.archives.unreadable')));
            } finally {
              queued -= data.length;
              if (queued <= HIGH_WATER / 2) resume();
            }
          });
          if (last) settle();
        };
        file.start();
      }),
    );
  });
  unzip.register(UnzipInflate);
  // Only the file entries: never the central directory, which the reader could misread as files.
  const end = await entriesEnd(zipPath).catch(() => null);
  if (end === null) throw new ArchiveError('server.archives.unreadable');
  const input = createReadStream(zipPath, { end: Math.max(0, end - 1) });
  try {
    for await (const chunk of end > 0 ? input : []) {
      if (failure) break;
      unzip.push(chunk as Uint8Array);
      while (queued > HIGH_WATER && !failure) await new Promise<void>((r) => (wake = r));
    }
    if (!failure) {
      unzip.push(new Uint8Array(0), true);
      // Unpacking runs as it's fed, so every file has ended by now; one that hasn't was cut off.
      if (unfinished.size) fail(new ArchiveError('server.archives.unreadable'));
    }
  } catch (err) {
    fail(new ArchiveError(checkFailure(err, 'server.archives.unreadable')));
  } finally {
    input.destroy();
  }
  // Every file is closed before anything is thrown, so the caller can delete the folder.
  const results = await Promise.allSettled(writes);
  if (failure) throw failure;
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) throw new ArchiveError(checkFailure(failed.reason, 'server.archives.unreadable'));
  await checkOriginals(dest);

  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path.join(dest, 'manifest.json'), 'utf8'));
  } catch {
    throw new ArchiveError('server.archives.noManifest');
  }
  const read = ManifestFile.safeParse(raw);
  if (!read.success) throw new ArchiveError('server.archives.notRailtally');
  const manifest: Manifest = read.data;
  const dbFile = path.join(dest, 'railtally.sqlite');
  try {
    await stat(dbFile);
  } catch {
    throw new ArchiveError('server.archives.noDatabase');
  }
  const check = openDatabase(dbFile);
  try {
    const pending = pendingMigrations(check);
    if (pending < 0) {
      throw new ArchiveError('server.archives.newerVersion', { version: String(manifest.version).slice(0, 40) });
    }
    check.$client.prepare('select count(*) from collections').get();
    const health = check.$client.pragma('quick_check', { simple: true });
    if (health !== 'ok') throw new ArchiveError('server.archives.databaseDamaged');
  } catch (err) {
    if (err instanceof ArchiveError) throw err;
    throw new ArchiveError('server.archives.notRailtallyDatabase');
  } finally {
    check.$client.close();
  }
  await trialOpen(dbFile, dest, opts.check);
  return manifest;
}

/**
 * Every original in an unpacked archive must be exactly the bytes its name (its SHA-256) says:
 * RailTally finds files by that name, so a wrong one would show the wrong photo or receipt, or
 * be taken for a file another collection shares (Codex adversarial review 2026-12-09, batch 3).
 */
async function checkOriginals(dest: string): Promise<void> {
  const root = path.join(dest, 'attachments');
  for await (const rel of walk(root)) {
    if (rel.startsWith('thumbs/')) continue; // made again if wrong; never shared by name
    const sha = rel.split('/').at(-1) ?? '';
    const hash = createHash('sha256');
    try {
      for await (const chunk of createReadStream(path.join(root, ...rel.split('/')))) hash.update(chunk as Buffer);
    } catch (err) {
      throw new ArchiveError(checkFailure(err, 'server.archives.unreadable'));
    }
    if (hash.digest('hex') !== sha) throw new ArchiveError('server.archives.fileDamaged', { name: sha.slice(0, 12) });
  }
}

/**
 * How many originals the unpacked archive's database lists that its attachments folder lacks
 * (an archive made before 2026-12-09 could miss some without saying so).
 */
export async function missingOriginals(dest: string): Promise<number> {
  const check = openDatabase(path.join(dest, 'railtally.sqlite'));
  let shas: { sha256: string }[];
  try {
    shas = check.$client.prepare('select distinct sha256 from attachments').all() as { sha256: string }[];
  } finally {
    check.$client.close();
  }
  let absent = 0;
  for (const { sha256 } of shas) {
    const file = path.join(dest, 'attachments', sha256.slice(0, 2), sha256.slice(2, 4), sha256);
    if (
      !(await stat(file).then(
        (s) => s.isFile(),
        () => false,
      ))
    )
      absent++;
  }
  return absent;
}

/**
 * Brings a copy of the archive's database up to date and checks its references, as the
 * server will when it opens it, so a restore that would fail at startup is refused before
 * anything is swapped (Codex review #1). The copy is thrown away: the server migrates the
 * real one itself, with its usual pre-migration backup.
 */
async function trialOpen(dbFile: string, dest: string, check?: (db: Db) => void): Promise<void> {
  const trialFile = path.join(dest, '.trial.sqlite');
  try {
    // Copying reads every page, so it can find damage quick_check missed (Antigravity review).
    const source = openDatabase(dbFile);
    try {
      source.$client.prepare('VACUUM INTO ?').run(trialFile);
    } catch (err) {
      throw new ArchiveError(checkFailure(err, 'server.archives.databaseDamaged'));
    } finally {
      source.$client.close();
    }
    const trial = openDatabase(trialFile);
    try {
      try {
        // Its pre-migration backup lands in the work folder, which the restore deletes.
        runMigrations(trial, { backupDir: path.join(dest, '.trial-backups') });
      } catch (err) {
        throw new ArchiveError(checkFailure(err, 'server.archives.cannotUpdate'));
      }
      check?.(trial);
    } finally {
      trial.$client.close();
    }
  } catch (err) {
    if (err instanceof ArchiveError) throw err;
    throw new ArchiveError(checkFailure(err, 'server.archives.databaseDamaged'));
  } finally {
    for (const suffix of ['', '-wal', '-shm']) await rm(`${trialFile}${suffix}`, { force: true });
    await rm(path.join(dest, '.trial-backups'), { recursive: true, force: true });
  }
}
