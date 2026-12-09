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

import { once } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import { type FileHandle, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { type MessageKey, type MessageParams, messageText } from '@railtally/core';
import { type Db, openDatabase, pendingMigrations, runMigrations } from '@railtally/db';
import { Unzip, UnzipInflate, Zip, ZipDeflate, ZipPassThrough } from 'fflate';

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
}

const NAME = /^railtally-([a-z-]+)-(\d{8}-\d{6})\.zip$/;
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
  },
): Promise<ArchiveInfo> {
  await mkdir(opts.folder, { recursive: true });
  const name = `railtally-${opts.label}-${stamp()}.zip`;
  const final = path.join(opts.folder, name);
  const temp = `${final}.part`;
  const snapshot = path.join(opts.folder, `.snapshot-${process.pid}-${Date.now()}.sqlite`);
  const missing: string[] = [];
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

    const out = createWriteStream(temp);
    const done = new Promise<void>((resolve, reject) => {
      out.on('finish', resolve);
      out.on('error', reject);
    });
    let zipError: Error | null = null;
    const zip = new Zip((err, chunk, last) => {
      if (err) zipError = err;
      else out.write(chunk);
      if (last) out.end();
    });
    // One file at a time, waiting for the disk to catch up: otherwise a slow disk lets the
    // whole archive pile up in memory (L2 review E4).
    const add = async (entry: string, bytes: Uint8Array, store: boolean) => {
      const f = store ? new ZipPassThrough(entry) : new ZipDeflate(entry, { level: 6 });
      zip.add(f);
      f.push(bytes, true);
      if (out.writableNeedDrain) await once(out, 'drain');
    };
    const manifest: Manifest = {
      app: 'RailTally',
      version: opts.version,
      createdAt: Date.now(),
      label: opts.label,
      ...(missing.length ? { missingFiles: missing } : {}),
    };
    await add('manifest.json', new TextEncoder().encode(JSON.stringify(manifest, null, 2)), false);
    await add('railtally.sqlite', await readFile(snapshot), false);
    // A file that vanishes between the check and here fails the archive (the read throws).
    for (const sha of originals) {
      const rel = original(sha);
      await add(`attachments/${rel}`, await readFile(path.join(opts.attachmentsDir, ...rel.split('/'))), true);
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
    zip.end();
    await done;
    if (zipError) throw zipError;
    await rename(temp, final);
  } finally {
    await rm(snapshot, { force: true });
    await rm(temp, { force: true });
  }
  const info = await stat(final);
  return {
    name,
    sizeBytes: info.size,
    createdAt: info.mtimeMs,
    ...(missing.length ? { missingFiles: missing.length } : {}),
  };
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

/**
 * Unpacks an archive into `dest` (which must not exist) and checks it: our manifest, a
 * RailTally database, not from a newer version. Returns the manifest.
 */
export async function extractArchive(zipPath: string, dest: string): Promise<Manifest> {
  await mkdir(dest, { recursive: false });
  const writes: Promise<void>[] = [];
  let bad: string | null = null;
  // Each file goes straight to disk as it unpacks, and the whole archive may unpack to at most
  // 20 times its size plus 100 MB (photos are stored as they are; the database shrinks a few
  // times), so a damaged or hostile zip can't fill the memory or the disk (L2 review E4).
  const maxTotal = (await stat(zipPath)).size * 20 + 100 * 1024 * 1024;
  let total = 0;
  let tooBig = false;
  const unzip = new Unzip((file) => {
    const entry = file.name;
    if (entry.endsWith('/')) return;
    if (entry !== 'manifest.json' && entry !== 'railtally.sqlite' && !ATTACHMENT_PATH.test(entry)) {
      bad = entry;
      return;
    }
    const target = path.join(dest, ...entry.split('/'));
    const written = new Promise<void>((resolve, reject) => {
      let chain: Promise<FileHandle> = mkdir(path.dirname(target), { recursive: true }).then(() => open(target, 'w'));
      chain.catch(() => {});
      file.ondata = (err, data, last) => {
        if (err) return reject(err);
        total += data.length;
        if (total > maxTotal) {
          tooBig = true;
          file.terminate();
          chain.then((h) => h.close()).catch(() => {});
          return reject(new Error('too large'));
        }
        chain = chain.then(async (h) => {
          await h.write(data);
          return h;
        });
        chain.catch(() => {});
        if (last) chain.then((h) => h.close()).then(resolve, reject);
      };
      file.start();
    });
    // Awaited below with Promise.all; marked handled here, since it can fail while reading goes on.
    written.catch(() => {});
    writes.push(written);
  });
  unzip.register(UnzipInflate);
  try {
    for await (const chunk of createReadStream(zipPath)) {
      if (tooBig) break;
      unzip.push(chunk as Uint8Array);
    }
    unzip.push(new Uint8Array(0), true);
    await Promise.all(writes);
  } catch (err) {
    if (tooBig) throw new ArchiveError('server.archives.unpacksTooBig');
    throw new ArchiveError(checkFailure(err, 'server.archives.unreadable'));
  }
  if (bad) throw new ArchiveError('server.archives.unexpectedFile', { name: String(bad).slice(0, 80) });

  let manifest: Manifest;
  try {
    manifest = JSON.parse(await readFile(path.join(dest, 'manifest.json'), 'utf8')) as Manifest;
  } catch {
    throw new ArchiveError('server.archives.noManifest');
  }
  if (manifest.app !== 'RailTally') throw new ArchiveError('server.archives.notRailtally');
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
  await trialOpen(dbFile, dest);
  return manifest;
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
async function trialOpen(dbFile: string, dest: string): Promise<void> {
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
      // Its pre-migration backup lands in the work folder, which the restore deletes.
      runMigrations(trial, { backupDir: path.join(dest, '.trial-backups') });
    } catch (err) {
      throw new ArchiveError(checkFailure(err, 'server.archives.cannotUpdate'));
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
