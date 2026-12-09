// Missing files on disk (2026-12-09): which attachment rows have no bytes in the attachments
// folder, and getting them back from an archive. Core (files/missing.ts) holds the rules for
// describing, forgetting and replacing them; this file only does the disk work.

import { createHash, type Hash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { type FileHandle, mkdir, open, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Db } from '@railtally/db';
import { Unzip, UnzipInflate } from 'fflate';
import { makeThumbnail } from './files/images.ts';
import type { FileStore } from './files/store.ts';

/**
 * Whether a stored file is there: only "no such file" counts as missing. Any other error (no
 * permission, a disk fault) is thrown, so a file that exists but can't be read right now is
 * never taken for gone and forgotten (Codex adversarial review of 0287f2e).
 */
export async function isMissing(file: string): Promise<boolean> {
  try {
    return !(await stat(file)).isFile();
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return true;
    throw err;
  }
}

/** The sha256 of every attachment row (any collection, trash included) whose file isn't on disk. */
export async function findMissingFiles(db: Db, store: FileStore): Promise<string[]> {
  const rows = db.$client.prepare('select distinct sha256 from attachments order by sha256').all() as {
    sha256: string;
  }[];
  const missing: string[] = [];
  for (const { sha256 } of rows) if (await isMissing(store.filePath(sha256))) missing.push(sha256);
  return missing;
}

/** One file is never more than this (uploads are capped well below it). */
const MAX_FILE_BYTES = 512 * 1024 * 1024;
const ORIGINAL = /^attachments\/[0-9a-f]{2}\/[0-9a-f]{2}\/([0-9a-f]{64})$/;

/**
 * Puts back the wanted files found in an archive zip. The zip is read as a stream and each
 * wanted file goes straight to a temporary file beside its place, hashed as it's written, so
 * memory stays small whatever the archive holds. A file is moved into place only if its bytes
 * hash to its name; anything else in the archive is left alone. Thumbnails are made afresh from
 * the checked file, never taken from the archive. Returns the sha256 of the files put back, and
 * how many entries the zip had (none: it isn't a zip at all).
 */
export async function recoverFromArchive(
  zipPath: string,
  wanted: Set<string>,
  store: FileStore,
): Promise<{ recovered: string[]; entries: number }> {
  const recovered: string[] = [];
  let entries = 0;
  const temps = new Set<string>();
  /** The last write of each file still being read: awaited after every chunk (backpressure). */
  const tails = new Map<string, Promise<unknown>>();
  const done: Promise<void>[] = [];
  const unzip = new Unzip((file) => {
    entries++;
    const sha = ORIGINAL.exec(file.name)?.[1];
    if (!sha || !wanted.has(sha) || tails.has(sha)) return;
    const target = store.filePath(sha);
    const temp = `${target}.tmp-recover-${process.pid}-${Date.now()}`;
    temps.add(temp);
    const hash: Hash = createHash('sha256');
    let size = 0;
    let chain: Promise<FileHandle | null> = mkdir(path.dirname(target), { recursive: true }).then(() =>
      open(temp, 'w'),
    );
    const finished = new Promise<void>((resolve) => {
      const giveUp = () => {
        chain = chain.then(async (h) => {
          await h?.close();
          return null;
        });
        tails.set(sha, chain);
        void chain.finally(() => {
          tails.delete(sha);
          resolve();
        });
      };
      file.ondata = (err, data, last) => {
        if (err) return giveUp();
        size += data.length;
        if (size > MAX_FILE_BYTES) {
          file.terminate();
          return giveUp();
        }
        hash.update(data);
        chain = chain.then(async (h) => {
          if (h) await h.write(data);
          return h;
        });
        tails.set(sha, chain);
        if (!last) return;
        const digest = hash.digest('hex');
        chain = chain.then(async (h) => {
          if (!h) return null;
          await h.sync();
          await h.close();
          // Only the right bytes go in, and never over a file that came back meanwhile.
          if (digest === sha && (await isMissing(target))) {
            await rename(temp, target);
            temps.delete(temp);
            recovered.push(sha);
          }
          return null;
        });
        tails.set(sha, chain);
        void chain.then(
          () => {
            tails.delete(sha);
            resolve();
          },
          () => {
            tails.delete(sha);
            resolve();
          },
        );
      };
      file.start();
    });
    done.push(finished);
  });
  unzip.register(UnzipInflate);
  try {
    for await (const chunk of createReadStream(zipPath)) {
      unzip.push(chunk as Uint8Array);
      if (tails.size) await Promise.allSettled([...tails.values()]);
    }
    unzip.push(new Uint8Array(0), true);
    await Promise.all(done);
  } finally {
    for (const temp of temps) await rm(temp, { force: true });
  }

  for (const sha of recovered) {
    if (!(await isMissing(store.thumbPath(sha)))) continue;
    const thumb = await makeThumbnail(store.filePath(sha));
    if (thumb) await store.putThumbnail(sha, thumb);
  }
  return { recovered: recovered.sort(), entries };
}
