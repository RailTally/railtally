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

import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type Db, openDatabase, pendingMigrations } from '@railtally/db';
import { Unzip, UnzipInflate, Zip, ZipDeflate, ZipPassThrough } from 'fflate';

export class ArchiveError extends Error {}

export interface ArchiveInfo {
  name: string;
  sizeBytes: number;
  createdAt: number;
}

export interface Manifest {
  app: 'RailTally';
  version: string;
  createdAt: number;
  label: string;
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
  opts: { attachmentsDir: string; folder: string; label: string; version: string },
): Promise<ArchiveInfo> {
  await mkdir(opts.folder, { recursive: true });
  const name = `railtally-${opts.label}-${stamp()}.zip`;
  const final = path.join(opts.folder, name);
  const temp = `${final}.part`;
  const snapshot = path.join(opts.folder, `.snapshot-${process.pid}-${Date.now()}.sqlite`);
  db.$client.prepare('VACUUM INTO ?').run(snapshot);

  try {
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
    const add = (entry: string, bytes: Uint8Array, store: boolean) => {
      const f = store ? new ZipPassThrough(entry) : new ZipDeflate(entry, { level: 6 });
      zip.add(f);
      f.push(bytes, true);
    };
    const manifest: Manifest = { app: 'RailTally', version: opts.version, createdAt: Date.now(), label: opts.label };
    add('manifest.json', new TextEncoder().encode(JSON.stringify(manifest, null, 2)), false);
    add('railtally.sqlite', await readFile(snapshot), false);
    for await (const rel of walk(opts.attachmentsDir)) {
      const entry = `attachments/${rel}`;
      if (!ATTACHMENT_PATH.test(entry)) continue;
      add(entry, await readFile(path.join(opts.attachmentsDir, rel)), ALREADY_COMPRESSED.test(entry));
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
  return { name, sizeBytes: info.size, createdAt: info.mtimeMs };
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
  if (!NAME.test(name)) throw new ArchiveError('Not an archive name.');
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
  const unzip = new Unzip((file) => {
    const entry = file.name;
    if (entry.endsWith('/')) return;
    if (entry !== 'manifest.json' && entry !== 'railtally.sqlite' && !ATTACHMENT_PATH.test(entry)) {
      bad = entry;
      return;
    }
    const target = path.join(dest, ...entry.split('/'));
    const chunks: Uint8Array[] = [];
    writes.push(
      new Promise<void>((resolve, reject) => {
        file.ondata = (err, data, last) => {
          if (err) return reject(err);
          chunks.push(data);
          if (last) {
            mkdir(path.dirname(target), { recursive: true })
              .then(() => writeFile(target, Buffer.concat(chunks)))
              .then(resolve, reject);
          }
        };
        file.start();
      }),
    );
  });
  unzip.register(UnzipInflate);
  try {
    for await (const chunk of createReadStream(zipPath)) unzip.push(chunk as Uint8Array);
    unzip.push(new Uint8Array(0), true);
    await Promise.all(writes);
  } catch {
    throw new ArchiveError("That file isn't a readable RailTally archive.");
  }
  if (bad) throw new ArchiveError(`That archive contains an unexpected file (${String(bad).slice(0, 80)}).`);

  let manifest: Manifest;
  try {
    manifest = JSON.parse(await readFile(path.join(dest, 'manifest.json'), 'utf8')) as Manifest;
  } catch {
    throw new ArchiveError("That file isn't a RailTally archive (no manifest).");
  }
  if (manifest.app !== 'RailTally') throw new ArchiveError("That file isn't a RailTally archive.");
  const dbFile = path.join(dest, 'railtally.sqlite');
  try {
    await stat(dbFile);
  } catch {
    throw new ArchiveError('That archive has no database in it.');
  }
  const check = openDatabase(dbFile);
  try {
    const pending = pendingMigrations(check);
    if (pending < 0) {
      throw new ArchiveError(
        `That archive was made by a newer RailTally (${manifest.version}). Update this install first, then restore.`,
      );
    }
    check.$client.prepare('select count(*) from collections').get();
  } catch (err) {
    if (err instanceof ArchiveError) throw err;
    throw new ArchiveError("That archive's database isn't a RailTally database.");
  } finally {
    check.$client.close();
  }
  return manifest;
}
