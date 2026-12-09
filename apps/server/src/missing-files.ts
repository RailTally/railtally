// Missing files on disk (2026-12-09): which attachment rows have no bytes in the attachments
// folder, and getting them back from an archive. Core (files/missing.ts) holds the rules for
// describing, forgetting and replacing them; this file only does the disk work.

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { Db } from '@railtally/db';
import { Unzip, UnzipInflate } from 'fflate';
import type { FileStore } from './files/store.ts';

/** The sha256 of every attachment row (any collection, trash included) whose file isn't on disk. */
export async function findMissingFiles(db: Db, store: FileStore): Promise<string[]> {
  const rows = db.$client.prepare('select distinct sha256 from attachments order by sha256').all() as {
    sha256: string;
  }[];
  const missing: string[] = [];
  for (const { sha256 } of rows) {
    const present = await stat(store.filePath(sha256)).then(
      (s) => s.isFile(),
      () => false,
    );
    if (!present) missing.push(sha256);
  }
  return missing;
}

/** One file is never more than this (uploads are capped well below it). */
const MAX_FILE_BYTES = 512 * 1024 * 1024;
const ORIGINAL = /^attachments\/[0-9a-f]{2}\/[0-9a-f]{2}\/([0-9a-f]{64})$/;
const THUMB = /^attachments\/thumbs\/[0-9a-f]{2}\/[0-9a-f]{2}\/([0-9a-f]{64})\.webp$/;

/**
 * Puts back the wanted files found in an archive zip, reading it as a stream (nothing else in
 * it is unpacked or changed). A file is kept only if its bytes hash to its name, so a damaged
 * or altered archive can't put the wrong file in place. Returns the sha256 of those put back.
 */
export async function recoverFromArchive(zipPath: string, wanted: Set<string>, store: FileStore): Promise<string[]> {
  const found = new Map<string, Uint8Array>();
  const thumbs = new Map<string, Uint8Array>();
  const reads: Promise<void>[] = [];
  const unzip = new Unzip((file) => {
    const original = ORIGINAL.exec(file.name)?.[1];
    const thumb = THUMB.exec(file.name)?.[1];
    const sha = original ?? thumb;
    if (!sha || !wanted.has(sha)) return;
    const read = new Promise<void>((resolve, reject) => {
      const parts: Uint8Array[] = [];
      let size = 0;
      file.ondata = (err, data, last) => {
        if (err) return reject(err);
        size += data.length;
        if (size > MAX_FILE_BYTES) {
          file.terminate();
          return resolve();
        }
        parts.push(data);
        if (!last) return;
        const bytes = Buffer.concat(parts);
        if (original) found.set(sha, bytes);
        else thumbs.set(sha, bytes);
        resolve();
      };
      file.start();
    });
    read.catch(() => {});
    reads.push(read);
  });
  unzip.register(UnzipInflate);
  for await (const chunk of createReadStream(zipPath)) unzip.push(chunk as Uint8Array);
  unzip.push(new Uint8Array(0), true);
  await Promise.allSettled(reads);

  const recovered: string[] = [];
  for (const [sha, bytes] of found) {
    if (createHash('sha256').update(bytes).digest('hex') !== sha) continue;
    await store.put(sha, bytes, thumbs.get(sha) ?? null);
    recovered.push(sha);
  }
  return recovered.sort();
}
